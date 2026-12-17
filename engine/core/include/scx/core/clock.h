#pragma once

#include <algorithm>
#include <chrono>
#include <cstdint>

namespace scx {

/** Whole milliseconds since a clock started. */
using Millis = std::int64_t;

/**
 * What time it is, for timers and event timestamps. Headless runs use a VirtualClock that moves
 * only when the run says so (`--at`, a script's `wait`), so a run does not depend on how fast
 * the machine is. Windowed runs use a SystemClock (D-57).
 */
class Clock {
 public:
  Clock() = default;
  Clock(const Clock&) = delete;
  Clock& operator=(const Clock&) = delete;
  Clock(Clock&&) = delete;
  Clock& operator=(Clock&&) = delete;
  virtual ~Clock() = default;

  virtual Millis now() const = 0;
  /** The same instant with a fraction of a millisecond, for performance.now. */
  virtual double now_precise() const { return static_cast<double>(now()); }
};

/** Starts at 0 and moves only forward, only when told. */
class VirtualClock final : public Clock {
 public:
  Millis now() const override { return now_; }

  /** Moves to `time`. A time in the past is ignored: the clock never runs backwards. */
  void advance_to(Millis time) { now_ = std::max(time, now_); }

 private:
  Millis now_ = 0;
};

/** The steady clock, counted from construction. */
class SystemClock final : public Clock {
 public:
  using Steady = std::chrono::steady_clock;

  SystemClock() : start_(Steady::now()) {}

  Millis now() const override {
    return std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now() - start_).count();
  }

  double now_precise() const override {
    return std::chrono::duration<double, std::milli>(Steady::now() - start_).count();
  }

  /** The steady-clock instant that is `time` on this clock, for an OS wait. */
  Steady::time_point at(Millis time) const { return start_ + std::chrono::milliseconds(time); }

 private:
  Steady::time_point start_;
};

}  // namespace scx
