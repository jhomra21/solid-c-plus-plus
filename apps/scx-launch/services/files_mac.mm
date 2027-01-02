#include <fcntl.h>
#include <pwd.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <cstdio>
#include <format>
#include <memory>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

#include "files.h"
#include "scx/core/planted.h"
#include "storage.h"

namespace scx::launch {

namespace {

/** An open file, closed at the end. */
class Descriptor {
 public:
  explicit Descriptor(int number) : number_(number) {}
  Descriptor(const Descriptor&) = delete;
  Descriptor& operator=(const Descriptor&) = delete;
  Descriptor(Descriptor&&) = delete;
  Descriptor& operator=(Descriptor&&) = delete;

  ~Descriptor() {
    if (number_ >= 0) close(number_);
  }

  int get() const { return number_; }
  bool valid() const { return number_ >= 0; }

 private:
  int number_;
};

struct CloseStream {
  void operator()(FILE* stream) const { std::fclose(stream); }
};

using Stream = std::unique_ptr<FILE, CloseStream>;

std::unexpected<FileError> failed(const char* what, int code) {
  return std::unexpected(FileError{
      .problem = code == ENOENT || code == ENOTDIR ? FileProblem::kMissing : FileProblem::kFailed,
      .message = std::format("{} failed: {}", what, std::generic_category().message(code)),
  });
}

std::expected<void, FileError> write_bytes(int file, std::string_view text) {
  while (!text.empty()) {
    const ssize_t written = write(file, text.data(), text.size());

    if (written < 0 && errno == EINTR) continue;

    if (written <= 0) return failed("write", written < 0 ? errno : EIO);
    text.remove_prefix(static_cast<std::size_t>(written));
  }

  return {};
}

/** Has the drive store the text before anything that is written later, so before the rename. */
std::expected<void, FileError> flush(int file) {
  // After fsync() alone the drive may store the rename first (fsync(2)). The barrier forbids that,
  // and does not wait for the disk, as F_FULLFSYNC does (fcntl(2)).
  if (fcntl(file, F_BARRIERFSYNC, 0) == 0) return {};
  const int code = errno;

  // A file system that has neither of them, for example on a server.
  if (code != ENOTSUP && code != ENOTTY && code != EINVAL) return failed("F_BARRIERFSYNC", code);

  if (fsync(file) != 0) return failed("fsync", errno);

  return {};
}

std::expected<void, FileError> write_all(int file, std::string_view text) {
  const bool full = planted::active(planted::kLaunchDiskFull);

  if (auto written = write_bytes(file, full ? text.substr(0, text.size() / 2) : text); !written) {
    return written;
  }

  if (full) return failed("write", ENOSPC);

  return flush(file);
}

/** The bug that [storage-atomic] is there for: the old text is gone before the new one is whole. */
std::expected<void, FileError> write_in_place(const std::filesystem::path& file,
                                              std::string_view text) {
  const Stream stream(std::fopen(file.c_str(), "we"));

  if (!stream) return failed("fopen", errno);

  while (!text.empty()) {
    const std::string_view part = text.substr(0, 4096);

    if (auto written = write_all(fileno(stream.get()), part); !written) return written;
    text.remove_prefix(part.size());
  }

  return {};
}

}  // namespace

std::expected<std::filesystem::path, std::string> storage_folder() {
  const auto home = user_home();

  if (!home) return std::unexpected(home.error());

  return *home / "Library" / "Application Support" / "Scx-launch";
}

std::expected<std::filesystem::path, std::string> user_home() {
  std::vector<char> text(16'384);
  passwd entry{};
  passwd* found = nullptr;

  if (getpwuid_r(getuid(), &entry, text.data(), text.size(), &found) != 0 || found == nullptr) {
    return std::unexpected("the account database has no home folder for this user");
  }

  return std::filesystem::path(entry.pw_dir);
}

std::expected<void, FileError> make_private_folder(const std::filesystem::path& folder) {
  std::error_code error;

  if (std::filesystem::is_directory(folder, error)) return {};
  std::filesystem::create_directories(folder.parent_path(), error);

  if (mkdir(folder.c_str(), 0700) == 0) return {};
  const int code = errno;

  // Another process of ours may have been first.
  if (std::filesystem::is_directory(folder, error)) return {};

  return failed("mkdir", code);
}

std::expected<std::string, FileError> read_file(const std::filesystem::path& file,
                                                std::size_t limit) {
  struct stat info{};

  // Looked at first: opening a pipe that somebody put there would wait for ever.
  if (stat(file.c_str(), &info) != 0) return failed("stat", errno);

  if (!S_ISREG(info.st_mode)) return failed("stat", EINVAL);

  if (std::cmp_greater(info.st_size, limit)) {
    return std::unexpected(FileError{
        .problem = FileProblem::kTooLarge,
        .message = "the file is larger than the limit",
    });
  }

  const Stream stream(std::fopen(file.c_str(), "re"));

  if (!stream) return failed("fopen", errno);
  std::string text(static_cast<std::size_t>(info.st_size), '\0');

  text.resize(std::fread(text.data(), 1, text.size(), stream.get()));

  if (std::ferror(stream.get()) != 0) return failed("fread", EIO);

  return text;
}

std::expected<void, FileError> replace_file(const std::filesystem::path& file,
                                            std::string_view text) {
  if (planted::active(planted::kLaunchWriteInPlace)) return write_in_place(file, text);
  const std::string name =
      std::format("{}.{}-XXXXXX{}", file.stem().string(), getpid(), kTemporaryEnding);
  std::string temporary = (file.parent_path() / name).string();

  // Makes the file with mode 0600. O_EXLOCK takes the lock in the same step, so a process that
  // cleans up never finds it unlocked.
  const Descriptor open_file(
      mkostemps(temporary.data(), static_cast<int>(kTemporaryEnding.size()), O_EXLOCK | O_CLOEXEC));

  if (!open_file.valid()) return failed("mkostemps", errno);
  auto done = write_all(open_file.get(), text);

  if (done) done = rename_over(temporary, file);

  if (!done) unlink(temporary.c_str());

  return done;
}

std::expected<void, FileError> rename_over(const std::filesystem::path& from,
                                           const std::filesystem::path& to) {
  if (rename(from.c_str(), to.c_str()) != 0) return failed("rename", errno);

  return {};
}

void remove_leftovers(const std::filesystem::path& folder) {
  for (const std::filesystem::path& file : leftovers_in(folder)) {
    struct stat info{};
    const char* const path = file.c_str();

    // No write of ours makes a link or a pipe.
    const bool ordinary = lstat(path, &info) == 0 && S_ISREG(info.st_mode);
    const Stream stream(ordinary ? std::fopen(path, "re") : nullptr);

    if (stream && flock(fileno(stream.get()), LOCK_EX | LOCK_NB) == 0) unlink(path);
  }
}

}  // namespace scx::launch
