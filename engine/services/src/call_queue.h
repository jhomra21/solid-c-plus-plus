#pragma once

#include <chrono>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

#include "scx/services/service.h"
#include "worker_host.h"

namespace scx::services {

/** One call on its way to the service thread. It owns everything it needs. */
struct Job {
  CallKey key;
  std::shared_ptr<const MethodEntry> method;
  /** The text of a JSON array. */
  std::string arguments;
};

/**
 * The calls that wait for the service thread, and what it is doing. The frame thread puts calls in
 * and takes unstarted ones back; the service thread runs them one at a time, in order. Owned by
 * both, and by the token of the running call. One mutex guards every member but `arrived_`, which
 * is the OS event the thread sleeps on.
 */
class CallQueue {
 public:
  // --- the frame thread ---

  /** False when a call that ran out of time still holds the thread. */
  bool push(Job job);
  /** Takes the call back when it has not started; tells the one that runs. */
  void cancel(CallKey key);
  void cancel_session(SessionId session);
  /** cancel(), and until the thread is free push() refuses. */
  void time_out(CallKey key);

  /**
   * No more calls. The ones that wait still run, until `limit`: then they are dropped and the
   * running one is told. True when the thread has ended, or is about to without touching anything.
   */
  bool finish(std::chrono::steady_clock::time_point limit);

  // --- the service thread ---

  /** The next call, when there is one; it is then the running one. */
  std::optional<Job> next();
  /** True when finish() was called and no call waits: the thread ends. */
  bool done() const;
  /** Sleeps until a call arrives or finish() is called; may also return for nothing. */
  void wait_for_work() { arrived_.wait(); }
  /** The running call is over. */
  void ran();
  /** The last thing the thread does. */
  void ended();

  // --- the running call's token ---

  bool cancelled(CallKey key) const;
  bool wait_cancelled(CallKey key, std::chrono::milliseconds limit);

 private:
  struct Running {
    CallKey key;
    bool cancelled = false;
  };

  bool cancelled_locked(CallKey key) const;
  void cancel_running();

  mutable std::mutex mutex_;
  std::condition_variable changed_;
  WakeEvent arrived_;
  std::deque<Job> waiting_;
  std::optional<Running> running_;
  /** The running call, or one that waited for it, ran out of time. */
  bool overdue_ = false;
  bool finishing_ = false;
  bool ended_ = false;
};

}  // namespace scx::services
