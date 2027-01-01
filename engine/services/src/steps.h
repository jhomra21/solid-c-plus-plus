#pragma once

#include <cstdint>

#include "scx/services/service.h"

namespace scx::services {

/**
 * The places in the bridge where the other thread may act between two steps of one. The model
 * service-settles-once (tools/tear/models/services.tear.ts) stops a thread there, so that a run
 * reaches the orders that matter and replays. Only a build with planted bugs has any code for it.
 */
enum class Step : std::uint8_t {
  // --- the service thread ---

  /** It runs, and has not looked for a call yet. */
  kStarted,
  /** It is about to sleep. */
  kIdle,
  /** It slept and something woke it. */
  kWoke,
  /** It has the next call, which has not begun. */
  kTook,
  /** The method has returned, and the call still holds the thread. */
  kReturned,
  /** The thread is free, and the answer is not in the outbox yet. */
  kFree,
  /** The answer was handed in. */
  kAnswered,
  /** No call waits and none will come. */
  kDone,

  // --- the frame thread ---

  /** The thread is about to be woken. */
  kRings,
  /** A call is in the queue. */
  kQueued,
  /** A call was settled as timed out, and the queue does not know it yet. */
  kTimedOut,
  /** time_out() is over. */
  kMarked,
  /** The outbox takes no answer of a cancelled call or a closed session any more, and the queue
   * still has it. */
  kForgotten,
  /** The thread was told to finish, and nobody waits for it yet. */
  kFinishing,
  /** The wait for the thread is over, and the outbox is still open. */
  kClosing,
};

#ifdef SCX_PLANTED_BUGS
using StepWatcher = void (*)(Step step, CallKey key);

/** Call it before the first bridge is made: the threads read it without a lock. */
void watch_steps(StepWatcher next);

void reach(Step step, CallKey key);
#else
constexpr void reach(Step /*step*/, CallKey /*key*/) {}
#endif

}  // namespace scx::services
