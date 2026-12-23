#include "dev_watch.h"

#include <system_error>
#include <utility>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN

#define NOMINMAX

#include <windows.h>
#else
#include <sys/stat.h>
#include <unistd.h>

#include <ctime>
#endif

#include "scx/core/planted.h"

namespace scx::detail {

namespace {

#ifdef _WIN32
// FILETIME counts 100 ns ticks from 1601; the Unix epoch is this many ticks later.
constexpr std::int64_t kUnixEpochTicks = 116444736000000000;
constexpr std::int64_t kNsPerTick = 100;

std::int64_t ticks_of(FILETIME time) {
  const std::uint64_t joined =
      (static_cast<std::uint64_t>(time.dwHighDateTime) << 32U) | time.dwLowDateTime;

  return (static_cast<std::int64_t>(joined) - kUnixEpochTicks) * kNsPerTick;
}

std::optional<FileStamp> stamp_of(const std::filesystem::path& path) {
  WIN32_FILE_ATTRIBUTE_DATA data{};

  if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &data) == 0) return std::nullopt;

  const std::uint64_t size =
      (static_cast<std::uint64_t>(data.nFileSizeHigh) << 32U) | data.nFileSizeLow;

  return FileStamp{.size = size, .mtime_ns = ticks_of(data.ftLastWriteTime)};
}

std::int64_t now_ns() {
  FILETIME now{};

  GetSystemTimeAsFileTime(&now);

  return ticks_of(now);
}
#else
constexpr std::int64_t kNsPerSecond = 1'000'000'000;

std::optional<FileStamp> stamp_of(const std::filesystem::path& path) {
  struct stat info{};

  if (stat(path.c_str(), &info) != 0) return std::nullopt;

#ifdef __APPLE__
  const timespec modified = info.st_mtimespec;
#else
  const timespec modified = info.st_mtim;
#endif

  return FileStamp{
      .size = static_cast<std::uint64_t>(info.st_size),
      .mtime_ns = (static_cast<std::int64_t>(modified.tv_sec) * kNsPerSecond) + modified.tv_nsec,
  };
}

std::int64_t now_ns() {
  timespec now{};

  clock_gettime(CLOCK_REALTIME, &now);

  return (static_cast<std::int64_t>(now.tv_sec) * kNsPerSecond) + now.tv_nsec;
}
#endif

}  // namespace

DevWatch::DevWatch(std::filesystem::path bundle, std::optional<std::uint64_t> parent)
    : bundle_(std::move(bundle)), accepted_(stamp_of(bundle_)), seen_(accepted_), parent_(parent) {
#ifdef _WIN32
  if (parent_) {
    parent_handle_ = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(*parent_));
    parent_missing_ = parent_handle_ == nullptr;
  }
#endif
}

DevWatch::~DevWatch() {
#ifdef _WIN32
  if (parent_handle_ != nullptr) CloseHandle(parent_handle_);
#endif
}

bool DevWatch::bundle_changed() {
  const std::optional<FileStamp> now = stamp_of(bundle_);

  if (!now && planted::active(planted::kMissingBundleReloads)) return true;

  if (!now || now == accepted_) return false;

  if (accepted_ && now->size == accepted_->size && planted::active(planted::kStampIgnoresMtime))
    return false;

  seen_ = now;

  return true;
}

double DevWatch::accepted_age_ms() const {
  if (!accepted_) return 0;

  constexpr double kNsPerMs = 1'000'000.0;

  return static_cast<double>(now_ns() - accepted_->mtime_ns) / kNsPerMs;
}

bool DevWatch::parent_gone() const {
  if (!parent_) return false;

#ifdef _WIN32
  return parent_missing_ || WaitForSingleObject(parent_handle_, 0) == WAIT_OBJECT_0;
#else
  // The host is the CLI's child, so when the CLI dies the host is handed to another parent.
  return parent_missing_ || std::cmp_not_equal(getppid(), *parent_);
#endif
}

}  // namespace scx::detail
