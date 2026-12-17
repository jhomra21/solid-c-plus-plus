#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>

#include "scx/core/clock.h"
#include "scx/js/runtime.h"

namespace scx::runtime {

/** The longest delay a timer takes, as in browsers: 2^31 - 1 ms. Longer ones are clamped. */
inline constexpr std::int64_t kMaxTimerDelayMs = 2147483647;

/** A timer set from inside a timer callback more than this many levels deep waits at least 4 ms
 * (HTML). */
inline constexpr int kNestingClampLevel = 5;
inline constexpr Millis kNestedMinDelayMs = 4;

/**
 * `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval` and `performance.now` for any
 * js::Runtime, on a scx::Clock: a VirtualClock in headless runs (the host moves it), a SystemClock
 * in a window. The rules are the HTML ones, so a page's timer code behaves the same here:
 *
 *  - Timers run in order of due time, then creation order. One run_due() pass runs the timers that
 *    were due when it started; a timer set during the pass (even with delay 0) waits for the next
 *    pass, so `setInterval(f, 0)` cannot starve a frame.
 *  - The callback must be a function: a string is a TypeError (nothing is evaluated). An object
 *    that is not a function is refused when the timer is due, as an error of that callback.
 *  - The delay is a number: NaN and negatives are 0, anything above 2^31 - 1 is clamped, a fraction
 *    is cut off. Extra arguments go to the callback.
 *  - clearTimeout and clearInterval take either kind of id; an unknown id does nothing.
 *  - A callback that throws does not stop the others; an interval is armed again either way.
 *  - After more than five nested levels a timer waits at least 4 ms, so a self-arming chain of
 *    zero-delay timers still moves a virtual clock.
 *
 * The host functions share state with the Timers object through a shared pointer. After the object
 * is destroyed they still exist in the runtime and do nothing, so a script that outlives its host
 * cannot touch freed memory.
 *
 * Use it from one thread (D-23).
 */
class Timers {
 public:
  /** Runs one due callback. The host decides how (it counts the entry, drains microtasks). */
  using Invoke = std::function<void(const js::Object& callback, std::span<const js::Value> args)>;

  Timers(js::Runtime& runtime, const Clock& clock);
  Timers(const Timers&) = delete;
  Timers& operator=(const Timers&) = delete;
  Timers(Timers&&) = delete;
  Timers& operator=(Timers&&) = delete;
  ~Timers();

  /** Puts the five functions on the runtime's global object. */
  js::Result<void> install();

  /** The due time of the earliest timer, or none. */
  std::optional<Millis> next_due() const;
  std::size_t pending() const;

  /** Runs the timers due at `now` that existed when the call began; returns how many ran. */
  std::size_t run_due(Millis now, const Invoke& invoke);

  /** Forgets every timer (a reload, or the end of the run). */
  void clear();

 private:
  struct State;
  std::shared_ptr<State> state_;
  js::Runtime* runtime_;
};

}  // namespace scx::runtime
