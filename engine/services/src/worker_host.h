#pragma once

#include <chrono>
#include <functional>
#include <future>
#include <thread>

/** What the service thread needs from its OS: worker_host_win.cc and worker_host_mac.mm. */
namespace scx::services {

/** Wakes one sleeping thread. A set() before the wait() is not lost; several count as one. */
class WakeEvent {
 public:
  WakeEvent();
  WakeEvent(const WakeEvent&) = delete;
  WakeEvent& operator=(const WakeEvent&) = delete;
  WakeEvent(WakeEvent&&) = delete;
  WakeEvent& operator=(WakeEvent&&) = delete;
  ~WakeEvent();

  /** Any thread. */
  void set();
  /**
   * The thread that waits. On Windows it also handles the thread's window messages, which a
   * single-threaded COM apartment needs, so it may return with no set().
   */
  void wait();

 private:
  /** The OS object: an event handle on Windows, a dispatch semaphore on macOS. */
  void* handle_;
};

/**
 * A thread whose end can be waited for with a limit. What runs on it after its function counts too:
 * the destructors of its thread_local objects, and on Windows the code that DLLs run when a thread
 * ends. Code that a service loads into the process leaves both behind, and it may hang.
 */
class WorkerThread {
 public:
  /** Throws std::system_error when the OS gives no thread. */
  explicit WorkerThread(std::function<void()> body);

  /**
   * True when the thread is gone. False when it still lives after `limit`: then this object can not
   * be destroyed, and the process must end through end_process().
   */
  bool join_within(std::chrono::milliseconds limit);

 private:
  /** Ready when the thread's own objects are destroyed. macOS waits for it, which has no timed join
   * of a thread; Windows waits for the thread itself. */
  std::future<void> ended_;
  std::thread thread_;
};

/** Runs the whole life of the service thread inside what the OS wants around it. */
void with_thread_setup(const std::function<void()>& body);

/** Runs one call inside what the OS wants around it. */
void with_call_setup(const std::function<void()>& body);

/**
 * Ends this process now, without running any more of it: no destructor, no exit handler, no wait
 * for another thread. For a service call that never returns (D-74), after the output was flushed.
 */
[[noreturn]] void end_process(int code);

}  // namespace scx::services
