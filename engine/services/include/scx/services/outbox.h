#pragma once

#include <cstdint>
#include <functional>
#include <mutex>
#include <set>
#include <string>
#include <vector>

#include "scx/services/provider.h"
#include "scx/services/service.h"
#include "scx/services/waiting_items.h"

namespace scx::services {

/**
 * The only way anything reaches JS from another thread. The service thread puts answers in and
 * wakes the loop; the frame thread takes them out. Owned by both, so it outlives either.
 *
 * It also decides which answer of a call counts. A call is open from expect() until its first
 * answer or its forget(), and all of them hold the one mutex, so a real answer, a timeout and a
 * cancel that race settle the call once.
 */
class Outbox {
 public:
  /** From now on this call may be answered, once. */
  void expect(CallKey key);

  /**
   * Answers a call and wakes the loop. Any thread. A call that is not open (answered, cancelled,
   * out of time, or its session is gone) drops the answer and counts it. An answer that JSON or
   * the limits cannot carry becomes a failure with a code.
   */
  void answer(CallKey key, const Reply& reply);
  /**
   * answer() from the frame thread, which is about to take() and needs no wake. False when the call
   * is not open. That is not counted: this answer comes from no service.
   */
  bool answer_here(CallKey key, const Reply& reply);

  /** The call needs no answer any more, and one that waits is dropped. */
  void forget(CallKey key);
  void forget_session(SessionId session);

  /** Everything that waits, in the order it was put in. */
  std::vector<Item> take();
  bool empty() const;

  /**
   * What wakes the frame thread's loop. It is called with the mutex held, so it must not call back
   * here or wait for the frame thread; posting to the OS queue does neither.
   */
  void set_waker(std::function<void()> waker);
  /** After this returns the waker is never called again, and answers are dropped. */
  void close();

  /** Answers of the service thread that had no open call. */
  std::uint64_t dropped() const;

 private:
  bool put(CallKey key, const Reply& reply, bool from_service);

  mutable std::mutex mutex_;
  std::set<CallKey> open_;
  WaitingItems waiting_;
  std::function<void()> waker_;
  std::uint64_t dropped_ = 0;
  bool closed_ = false;
};

}  // namespace scx::services
