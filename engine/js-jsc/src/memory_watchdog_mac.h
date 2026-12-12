#pragma once

#include <condition_variable>
#include <cstddef>
#include <mutex>
#include <thread>

namespace scx::js_jsc {

/** The process's physical footprint in bytes, the number Activity Monitor shows as Memory. */
std::size_t process_footprint();

/**
 * JavaScriptCore's C API has no heap limit and no out-of-memory callback, so a runtime made with a
 * limit gets this thread. Every 5 ms it compares the process footprint with the footprint when
 * the runtime was made plus the limit. Past it, it prints the same JSON line as V8's handler and
 * exits with status 70. The limit is on growth of the whole process, which is what a JS heap that
 * runs away looks like from outside.
 */
class MemoryWatchdog {
 public:
  explicit MemoryWatchdog(std::size_t limit_bytes);
  MemoryWatchdog(const MemoryWatchdog&) = delete;
  MemoryWatchdog& operator=(const MemoryWatchdog&) = delete;
  MemoryWatchdog(MemoryWatchdog&&) = delete;
  MemoryWatchdog& operator=(MemoryWatchdog&&) = delete;
  ~MemoryWatchdog();

 private:
  void watch(std::size_t ceiling);

  std::mutex mutex_;
  std::condition_variable wake_;
  bool stop_ = false;
  std::thread thread_;
};

}  // namespace scx::js_jsc
