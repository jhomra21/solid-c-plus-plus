#pragma once

#include <v8.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <optional>
#include <thread>

namespace scx::js_v8 {

/**
 * The dev watchdog (D-61 Q2, D-58 rule H): one thread that ends a JS entry (a script, a call or a
 * microtask drain) that has run longer than a limit, by calling the isolate's TerminateExecution.
 * It exists only when a runtime was made with a watchdog limit: `--dev` and the E2E runs ask for
 * it, a shipped app never starts the thread.
 *
 * Ways it can go wrong, and what stops each:
 *  - It fires after the entry ended (a late wake): the entry's end and the firing take the same
 *    lock, and firing needs an entry in progress, so a finished entry is never terminated.
 *  - The termination stays pending and kills the next entry: leave() cancels it on the isolate's
 *    own thread before the next entry starts.
 *  - A nested entry (a host function that evaluates more script) resets the clock: only the
 *    outermost entry starts and ends a timing.
 *  - The thread outlives the isolate: the destructor stops and joins it before the runtime
 *    disposes the isolate.
 */
class Watchdog {
 public:
  Watchdog(::v8::Isolate* isolate, std::chrono::milliseconds limit);
  Watchdog(const Watchdog&) = delete;
  Watchdog& operator=(const Watchdog&) = delete;
  Watchdog(Watchdog&&) = delete;
  Watchdog& operator=(Watchdog&&) = delete;
  ~Watchdog();

  /** An entry into JS begins. Call from the isolate's thread. */
  void enter();
  /** The entry ended. True when the watchdog terminated it (and the termination is cancelled). */
  bool leave();

  std::chrono::milliseconds limit() const { return limit_; }

 private:
  void watch();

  ::v8::Isolate* isolate_;
  std::chrono::milliseconds limit_;
  std::mutex lock_;
  std::condition_variable wake_;
  int depth_ = 0;
  std::optional<std::chrono::steady_clock::time_point> started_;
  bool fired_ = false;
  bool stop_ = false;
  std::thread thread_;
};

}  // namespace scx::js_v8
