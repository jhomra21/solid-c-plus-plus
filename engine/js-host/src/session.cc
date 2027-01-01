#include "scx/js_host/session.h"

#include <chrono>
#include <format>
#include <optional>

#include "scx/core/planted.h"
#include "scx/core/startup_trace.h"
#include "scx/tree/reason.h"

namespace scx::js_host {
using js::Error;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Runtime;
using js::Value;
using runtime::ConsoleSink;

namespace {

void append_escaped(std::string& out, std::string_view text) {
  for (const char letter : text) {
    const auto code = static_cast<unsigned char>(letter);

    if (letter == '"' || letter == '\\') {
      out += '\\';
      out += letter;
    } else if (code < 0x20) {
      out += std::format("\\u{:04x}", code);
    } else {
      out += letter;
    }
  }
}

void append_field(std::string& out, std::string_view name, std::string_view value) {
  out += std::format(R"(,"{}":")", name);
  append_escaped(out, value);
  out += '"';
}

/** Adds the time between its creation and its end to a total, and counts one entry into JS. */
class JsTimer {
 public:
  JsTimer(std::chrono::nanoseconds& total, std::uint64_t& entries)
      : total_(&total), start_(std::chrono::steady_clock::now()) {
    ++entries;
  }
  JsTimer(const JsTimer&) = delete;
  JsTimer& operator=(const JsTimer&) = delete;
  JsTimer(JsTimer&&) = delete;
  JsTimer& operator=(JsTimer&&) = delete;
  ~JsTimer() {
    *total_ += std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now() - start_);
  }

 private:
  std::chrono::nanoseconds* total_;
  std::chrono::steady_clock::time_point start_;
};

}  // namespace

std::string console_json(std::string_view level, std::string_view text) {
  std::string out = R"({"type":"console")";

  append_field(out, "level", level);
  append_field(out, "text", text);
  out += '}';

  return out;
}

std::string report_json(const Report& report) {
  std::string out = R"({"type":"error")";

  append_field(out, "kind", report.kind);
  append_field(out, "stage", report.stage);
  append_field(out, "message", report.message);
  append_field(out, "stack", report.stack);

  if (!report.reason.empty()) append_field(out, "reason", report.reason);
  out += '}';

  return out;
}

Result<std::unique_ptr<Session>> Session::create(Runtime& runtime, tree::Document& document,
                                                 BridgeHooks hooks, ConsoleSink console,
                                                 const Clock& clock) {
  if (auto globals = runtime::install_globals(runtime, std::move(console)); !globals) {
    return std::unexpected(std::move(globals.error()));
  }

  auto timers = std::make_unique<runtime::Timers>(runtime, clock);

  if (auto installed = timers->install(); !installed) {
    return std::unexpected(std::move(installed.error()));
  }

  std::unique_ptr<Session> session(new Session(runtime));

  // A requested frame is what makes the next window frame enter JS (pump_if_wanted).
  hooks.request_frame = [raw = session.get(), asked = std::move(hooks.request_frame)] {
    raw->frame_wanted_ = true;

    if (asked) asked();
  };

  session->document_ = &document;
  auto bridge = HostBridge::install(runtime, document, *session->events_, std::move(hooks));

  if (!bridge) return std::unexpected(std::move(bridge.error()));

  session->bridge_ = std::move(*bridge);
  session->timers_ = std::move(timers);

  return session;
}

void Session::record_error(std::string stage, const Error& error) {
  ++error_count_;
  reports_.push_back({
      .kind = "js_error",
      .stage = std::move(stage),
      .message = error.message,
      .stack = error.stack,
  });
}

void Session::run_frame_hook() {
  if (broken_) return;
  const JsTimer timer(js_time_, js_entries_);
  const auto hook = runtime_->get_property(runtime_->global(), kFrameHook);

  if (!hook) {
    record_error("frame hook", hook.error());

    return;
  }

  const Object function = hook->as_object();

  if (!function) return;

  if (const auto called = runtime_->call(function, {}); !called) {
    record_error("frame hook", called.error());
  }
}

bool Session::drain(std::string stage) {
  const JsTimer timer(js_time_, js_entries_);

  if (auto drained = runtime_->drain_microtasks(); !drained) {
    record_error(std::move(stage), drained.error());

    return false;
  }

  return true;
}

void Session::run_timer_callback(const Object& callback, std::span<const Value> args) {
  std::optional<Result<Value>> called;

  {
    const JsTimer timer(js_time_, js_entries_);

    called.emplace(runtime_->call(callback, args));
  }

  if (!*called) record_error("timer", called->error());
  drain("microtasks");
}

std::size_t Session::run_timers(Millis now) {
  const std::size_t ran =
      timers_->run_due(now, [this](const Object& callback, std::span<const Value> args) {
        run_timer_callback(callback, args);
      });

  if (ran != 0) frame_wanted_ = true;

  return ran;
}

bool Session::load(std::string_view source, std::string_view name) {
  startup::mark("js_bundle_eval_start");
  std::optional<Result<Value>> evaluated;

  {
    const JsTimer timer(js_time_, js_entries_);

    evaluated.emplace(runtime_->eval(source, name));
  }

  const auto& result = *evaluated;

  startup::mark("js_bundle_eval_done");

  if (!result) {
    record_error("load", result.error());
    pump();

    return false;
  }

  return pump().status != tree::ApplyStatus::kRejected && error_count_ == 0;
}

bool Session::call(std::string_view name, std::span<const Value> args) {
  std::optional<Result<Value>> called;

  {
    const JsTimer timer(js_time_, js_entries_);

    called.emplace(call_global(*runtime_, name, args));
  }

  const auto& result = *called;
  const std::size_t before = error_count_;

  if (!result) record_error("call:" + std::string(name), result.error());
  pump();

  return error_count_ == before && result.has_value();
}

Result<void> Session::set_global_object(std::string_view name,
                                        std::span<const std::pair<std::string, Value>> fields) {
  const Object object = runtime_->make_object();

  for (const auto& [key, value] : fields) {
    if (auto set = runtime_->set_property(object, key, value); !set) return set;
  }

  return runtime_->set_property(runtime_->global(), name, Value::object(object));
}

Result<void> Session::check_settled(Millis target) const {
  const auto endless = [](std::string_view what) {
    return std::unexpected(Error{
        .message = std::format("{} passes of timers and service answers ran and more {}: they do "
                               "not settle",
                               kMaxTimerRuns, what),
    });
  };

  const std::optional<Millis> due = timers_->next_due();

  if (due && *due <= target) return endless("timers are due");

  if (bridge_->answers_ready()) return endless("answers wait");

  return {};
}

Result<std::size_t> Session::advance_virtual(VirtualClock& clock, Millis target) {
  std::size_t total = 0;
  const bool leaves_overdue = planted::active(planted::kOverdueAtNow);

  for (int round = 0; round < kMaxTimerRuns; ++round) {
    if (bridge_->answers_ready()) {
      deliver_answers();
      pump();
      continue;
    }

    const std::optional<Millis> due = timers_->next_due();

    if (!due || *due > target || (leaves_overdue && *due == target)) break;
    clock.advance_to(*due);
    total += run_timers(clock.now());
    pump();
  }

  if (planted::active(planted::kIdleEntersJs)) pump();

  if (!leaves_overdue) {
    if (auto settled = check_settled(target); !settled) return std::unexpected(settled.error());
  }

  clock.advance_to(target);

  return total;
}

bool Session::turn_due(Millis now) const {
  // A header that JS broke has no size to trust: the dispatch reports it.
  if (frame_wanted_ || events_->size() != 0 || !events_->check().empty()) return true;

  if (bridge_->answers_ready()) return true;
  const std::optional<Millis> timer = timers_->next_due();

  return timer && *timer <= now;
}

bool Session::pump_if_wanted() {
  if (!frame_wanted_) return false;
  pump();

  return true;
}

tree::ApplyResult Session::pump() {
  run_frame_hook();
  drain("microtasks");
  tree::ApplyResult result = apply_batch();

  // A frame asked for while this one ran is served by it.
  frame_wanted_ = false;

  return result;
}

tree::ApplyResult Session::apply_batch() {
  if (broken_) {
    // JS is ahead of the engine: what it wrote since is not applied, whatever it is.
    document_->buffer().reset();

    return {.status = tree::ApplyStatus::kApplied, .frame_seq = document_->tree().frame_seq()};
  }

  tree::ApplyResult result = bridge_->apply();

  if (result.status == tree::ApplyStatus::kRejected) {
    ++error_count_;
    broken_ = true;
    bridge_->mark_broken();
    reports_.push_back({
        .kind = "rejected",
        .stage = "apply",
        .message = result.detail,
        .reason = std::string(tree::reason_name(result.reason)),
    });
  }

  return result;
}

Dispatched Session::dispatch_events() {
  Dispatched out;

  if (broken_) {
    events_->clear();

    return out;
  }

  if (const std::string problem = events_->check(); !problem.empty()) {
    ++error_count_;
    reports_.push_back({.kind = "rejected", .stage = "events", .message = problem});
    events_->clear();

    return out;
  }

  out.records = events_->size();
  out.dropped = events_->take_dropped();

  if (out.records == 0) return out;
  frame_wanted_ = true;

  if (!bridge_->has_dispatch()) {
    events_->clear();

    return out;
  }

  std::optional<Result<Value>> called;

  {
    const JsTimer timer(js_time_, js_entries_);

    called.emplace(runtime_->call(bridge_->dispatch_callback(), {}));
  }

  if (!*called) record_error("dispatch", called->error());
  drain("microtasks");
  out.stale = bridge_->take_events_dropped();

  if (const std::string problem = events_->check(); !problem.empty()) {
    ++error_count_;
    reports_.push_back({.kind = "rejected", .stage = "events", .message = problem});
    events_->clear();
  } else {
    // What JS did not take (it threw before reading) is gone with this dispatch.
    events_->clear();
  }

  return out;
}

void Session::deliver_answers() {
  if (!bridge_->answers_ready()) return;
  const std::vector<services::Item> items = bridge_->take_answers();
  const Object& callback = bridge_->answers_callback();

  if (broken_ || items.empty() || !callback) return;
  constexpr std::size_t kItemArguments = 4;
  std::vector<Value> args;

  args.reserve(items.size() * kItemArguments);

  for (const services::Item& item : items) {
    args.push_back(Value::string(item.kind == services::Item::Kind::kAnswer ? "answer" : "event"));
    args.push_back(Value::number(static_cast<double>(item.key.id)));
    args.push_back(Value::number(item.ok ? 1 : 0));
    args.push_back(Value::string(item.text));
  }

  frame_wanted_ = true;
  std::optional<Result<Value>> called;

  {
    const JsTimer timer(js_time_, js_entries_);

    called.emplace(runtime_->call(callback, args));
  }

  if (!*called) record_error("answers", called->error());
  drain("microtasks");
}

std::vector<Report> Session::take_reports() { return std::exchange(reports_, {}); }

}  // namespace scx::js_host
