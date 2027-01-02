#include <fcntl.h>
#include <pwd.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <cerrno>
#include <format>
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

std::unexpected<FileError> failed(const char* what, int code) {
  return std::unexpected(FileError{
      .problem = code == ENOENT || code == ENOTDIR ? FileProblem::kMissing : FileProblem::kFailed,
      .message = std::format("{} failed: {}", what, std::generic_category().message(code)),
  });
}

std::filesystem::path temporary_for(const std::filesystem::path& file) {
  static unsigned count = 0;

  ++count;

  return file.parent_path() / std::format("{}.{}-{}-{}{}", file.stem().string(), getpid(),
                                          clock_gettime_nsec_np(CLOCK_UPTIME_RAW), count,
                                          kTemporaryEnding);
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

std::expected<void, FileError> write_all(int file, std::string_view text) {
  const bool full = planted::active(planted::kLaunchDiskFull);

  if (auto written = write_bytes(file, full ? text.substr(0, text.size() / 2) : text); !written) {
    return written;
  }

  if (full) return failed("write", ENOSPC);

  // fsync() on macOS leaves the text in the drive's cache. Not every file system has the stronger
  // one.
  if (fcntl(file, F_FULLFSYNC) != 0 && fsync(file) != 0) return failed("fsync", errno);

  return {};
}

/** The bug that [storage-atomic] is there for: the old text is gone before the new one is whole. */
std::expected<void, FileError> write_in_place(const std::filesystem::path& file,
                                              std::string_view text) {
  const Descriptor open_file(open(file.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600));

  if (!open_file.valid()) return failed("open", errno);

  while (!text.empty()) {
    const std::string_view part = text.substr(0, 4096);

    if (auto written = write_all(open_file.get(), part); !written) return written;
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
  // Without O_NONBLOCK, opening a pipe that somebody put there would wait for ever.
  const Descriptor open_file(open(file.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK));

  if (!open_file.valid()) return failed("open", errno);
  struct stat info{};

  if (fstat(open_file.get(), &info) != 0) return failed("fstat", errno);

  if (!S_ISREG(info.st_mode)) return failed("open", EINVAL);

  if (std::cmp_greater(info.st_size, limit)) {
    return std::unexpected(FileError{.problem = FileProblem::kTooLarge,
                                     .message = "the file is larger than the limit"});
  }

  std::string text(static_cast<std::size_t>(info.st_size), '\0');
  std::size_t at = 0;

  while (at < text.size()) {
    const ssize_t got =
        pread(open_file.get(), &text.at(at), text.size() - at, static_cast<off_t>(at));

    if (got < 0 && errno == EINTR) continue;

    if (got < 0) return failed("read", errno);

    if (got == 0) break;
    at += static_cast<std::size_t>(got);
  }

  text.resize(at);

  return text;
}

std::expected<void, FileError> replace_file(const std::filesystem::path& file,
                                            std::string_view text) {
  if (planted::active(planted::kLaunchWriteInPlace)) return write_in_place(file, text);
  const std::filesystem::path temporary = temporary_for(file);

  // O_EXLOCK takes the lock in the same step, so a process that cleans up never finds it unlocked.
  const Descriptor open_file(open(
      temporary.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_EXLOCK | O_NOFOLLOW | O_CLOEXEC, 0600));

  if (!open_file.valid()) return failed("open", errno);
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
  std::error_code error;

  for (const auto& entry : std::filesystem::directory_iterator(folder, error)) {
    if (entry.path().extension() != kTemporaryEnding) continue;
    const Descriptor open_file(
        open(entry.path().c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));

    // A link cannot be opened this way, and no write of ours makes one.
    if (!open_file.valid() || flock(open_file.get(), LOCK_EX | LOCK_NB) == 0) {
      unlink(entry.path().c_str());
    }
  }
}

}  // namespace scx::launch
