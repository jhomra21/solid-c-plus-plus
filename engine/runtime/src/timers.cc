#include "scx/runtime/timers.h"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <string>
#include <utility>
#include <vector>

#include "scx/core/planted.h"

namespace scx::runtime {

using js::Error;
using js::ErrorKind;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Value;

namespace {

struct Timer {
  std::int64_t id = 0;
  std::uint64_t seq = 0;
  Millis due = 0;
  /** The repeat interval for setInterval, empty for setTimeout. */
  std::optional<Millis> interval;
  int nesting = 0;
  Object callback;
  std::vector<Value> args;
};

std::optional<double> number_of(const Value& value) {
  if (const auto number = value.as_number()) return number;

  if (const auto flag = value.as_bool()) return *flag ? 1.0 : 0.0;

  if (const std::string* text = value.as_string()) {
    double parsed = 0;
    const auto done = std::from_chars(text->data(), text->data() + text->size(), parsed);

    if (done.ec == std::errc() && done.ptr == text->data() + text->size()) return parsed;
  }

  return std::nullopt;
}

/** The delay in whole milliseconds: NaN and negatives are 0, huge values are clamped. */
Millis delay_of(const Value* value) {
  const std::optional<double> number = value == nullptr ? std::nullopt : number_of(*value);

  if (!number || std::isnan(*number) || *number <= 0) return 0;

  if (*number >= static_cast<double>(kMaxTimerDelayMs) &&
      !planted::active(planted::kTimerHugeDelayUnclamped)) {
    return kMaxTimerDelayMs;
  }

  return static_cast<Millis>(std::trunc(*number));
}

Error type_error(std::string message) {
  return Error{.message = std::move(message), .kind = ErrorKind::kTypeError};
}

}  // namespace

struct Timers::State {
  const Clock* clock = nullptr;
  bool disposed = false;
  std::vector<Timer> timers;
  std::int64_t next_id = 1;
  std::uint64_t next_seq = 0;
  /** The nesting level of the callback that is running, 0 outside any. */
  int running_level = 0;

  static Millis delay_for(Millis delay, int level) {
    return level > kNestingClampLevel ? std::max(delay, kNestedMinDelayMs) : delay;
  }

  Result<Value> add(std::span<const Value> args, bool repeat, std::string_view name) {
    const Object callback = args.empty() ? nullptr : args.front().as_object();

    if (!callback) {
      return std::unexpected(
          type_error(std::string(name) + " expects a function (a string is never evaluated)"));
    }

    const int level = running_level + 1;

    const Millis delay =
        delay_for(delay_of(args.size() > 1 ? &*std::next(args.begin()) : nullptr), level);

    Timer timer{
        .id = next_id++,
        .seq = next_seq++,
        .due = clock->now() + delay - (delay > 0 && planted::active(planted::kTimerEarly) ? 1 : 0),
        .interval = repeat ? std::optional<Millis>(delay) : std::nullopt,
        .nesting = level,
        .callback = callback,
    };

    if (args.size() > 2) timer.args.assign(args.begin() + 2, args.end());
    const std::int64_t id = timer.id;

    timers.push_back(std::move(timer));

    return Value::number(static_cast<double>(id));
  }

  Result<Value> cancel(std::span<const Value> args) {
    const std::optional<double> number = args.empty() ? std::nullopt : number_of(args.front());

    if (number && std::isfinite(*number)) {
      const auto id = static_cast<std::int64_t>(std::trunc(*number));

      const bool keeps_intervals = planted::active(planted::kClearIntervalIgnored);

      std::erase_if(timers, [id, keeps_intervals](const Timer& timer) {
        return timer.id == id && !(keeps_intervals && timer.interval);
      });
    }

    return Value();
  }

  /** Due order, then creation order (reversed under the planted tie bug). */
  static bool runs_first(const Timer& a, const Timer& b) {
    if (a.due != b.due) return a.due < b.due;

    return planted::active(planted::kTimerTieReversed) ? a.seq > b.seq : a.seq < b.seq;
  }

  /** The earliest timer that is due and older than `limit`, or the end. */
  std::vector<Timer>::iterator pick(Millis now, std::uint64_t limit) {
    auto best = timers.end();

    for (auto it = timers.begin(); it != timers.end(); ++it) {
      if (it->seq >= limit || it->due > now) continue;

      if (best == timers.end() || runs_first(*it, *best)) best = it;
    }

    return best;
  }
};

Timers::Timers(js::Runtime& runtime, const Clock& clock)
    : state_(std::make_shared<State>()), runtime_(&runtime) {
  state_->clock = &clock;
}

Timers::~Timers() {
  state_->disposed = true;
  state_->timers.clear();
  state_->clock = nullptr;
}

Result<void> Timers::install() {
  const Object global = runtime_->global();

  const auto bind = [&](const Object& target, std::string_view name,
                        HostFunction function) -> Result<void> {
    return runtime_->set_property(
        target, name,
        Value::object(runtime_->make_function(std::string(name), std::move(function))));
  };

  const std::shared_ptr<State> state = state_;

  const auto adder = [state](bool repeat, std::string_view name) -> HostFunction {
    return [state, repeat, name = std::string(name)](std::span<const Value> args) -> Result<Value> {
      if (state->disposed) return Value();

      return state->add(args, repeat, name);
    };
  };

  const HostFunction cancel = [state](std::span<const Value> args) -> Result<Value> {
    if (state->disposed) return Value();

    return state->cancel(args);
  };

  if (auto done = bind(global, "setTimeout", adder(false, "setTimeout")); !done) return done;

  if (auto done = bind(global, "setInterval", adder(true, "setInterval")); !done) return done;

  if (auto done = bind(global, "clearTimeout", cancel); !done) return done;

  if (auto done = bind(global, "clearInterval", cancel); !done) return done;

  const Object performance = runtime_->make_object();

  if (auto done = bind(performance, "now",
                       [state](std::span<const Value> /*args*/) -> Result<Value> {
                         if (state->disposed) return Value::number(0);

                         return Value::number(state->clock->now_precise() +
                                              (planted::active(planted::kNowOffByOne) ? 1 : 0));
                       });
      !done) {
    return done;
  }

  return runtime_->set_property(global, "performance", Value::object(performance));
}

std::optional<Millis> Timers::next_due() const {
  std::optional<Millis> earliest;

  for (const Timer& timer : state_->timers) {
    if (!earliest || timer.due < *earliest) earliest = timer.due;
  }

  return earliest;
}

std::size_t Timers::pending() const { return state_->timers.size(); }

void Timers::clear() { state_->timers.clear(); }

std::size_t Timers::run_due(Millis now, const Invoke& invoke) {
  State& state = *state_;

  const std::uint64_t limit =
      planted::active(planted::kTimerStarvesFrame) ? UINT64_MAX : state.next_seq;

  std::size_t ran = 0;

  while (!state.disposed) {
    const auto picked = state.pick(now, limit);

    if (picked == state.timers.end()) break;

    Timer& timer = *picked;
    const Object callback = timer.callback;
    const std::vector<Value> args = timer.args;
    const int level = timer.nesting;

    if (timer.interval) {
      // Armed again before the callback, so clearInterval inside it removes the new arming. The new
      // sequence number is past this pass's limit, so it waits for the next pass.
      timer.seq = state.next_seq++;
      timer.nesting = level + 1;
      timer.due = now + State::delay_for(*timer.interval, level + 1);
    } else {
      state.timers.erase(picked);
    }

    state.running_level = level;
    invoke(callback, args);
    state.running_level = 0;
    ++ran;
  }

  return ran;
}

}  // namespace scx::runtime
