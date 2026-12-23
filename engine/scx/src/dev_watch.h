#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <optional>

namespace scx::detail {

/** What tells that a file was written again: its size and its modification time. */
struct FileStamp {
  std::uint64_t size = 0;
  /** Nanoseconds since the Unix epoch. */
  std::int64_t mtime_ns = 0;

  bool operator==(const FileStamp&) const = default;
};

/**
 * What `--dev` watches from the window loop's deadline, on the main thread and with no thread of
 * its own (D-61): whether the bundle was written again, and whether the process that started the
 * host (the CLI, `--dev-parent`) is still alive. The CLI writes a bundle by temp file and rename
 * and gives each one a later modification time than the last, so a changed stamp means a whole new
 * file (plans/phase-2-design.md section 5, M6).
 */
class DevWatch {
 public:
  /** How often the loop wakes to look. */
  static constexpr std::chrono::milliseconds kPoll{100};

  /** Takes the bundle's stamp now, before the app reads it, so a save during startup is seen. */
  DevWatch(std::filesystem::path bundle, std::optional<std::uint64_t> parent);
  DevWatch(const DevWatch&) = delete;
  DevWatch& operator=(const DevWatch&) = delete;
  DevWatch(DevWatch&&) = delete;
  DevWatch& operator=(DevWatch&&) = delete;
  ~DevWatch();

  /** True when the file exists and its stamp is not the one last accepted. */
  bool bundle_changed();

  /** The stamp bundle_changed() saw becomes the accepted one; the same bytes are not tried again.
   */
  void accept() { accepted_ = seen_; }

  /** Milliseconds from the accepted file's modification to now. */
  double accepted_age_ms() const;

  /** The size of the bundle file the last bundle_changed() saw: what a reload reads. */
  std::uint64_t seen_bytes() const { return seen_ ? seen_->size : 0; }

  /** True when the parent process is gone. Always false when no parent was given. */
  bool parent_gone() const;

 private:
  std::filesystem::path bundle_;
  std::optional<FileStamp> accepted_;
  std::optional<FileStamp> seen_;
  std::optional<std::uint64_t> parent_;
#ifdef _WIN32
  // The parent's process handle. Held so a reused process id is not taken for the parent.
  void* parent_handle_ = nullptr;
#endif
  bool parent_missing_ = false;
};

}  // namespace scx::detail
