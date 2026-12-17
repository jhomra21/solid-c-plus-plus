#pragma once

#include <chrono>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/clock.h"
#include "scx/js/runtime.h"
#include "scx/js_host/host_bridge.h"
#include "scx/runtime/globals.h"
#include "scx/runtime/timers.h"
#include "scx/tree/document.h"

namespace scx::js_host {
using js::Error;
using js::ErrorKind;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Runtime;
using js::Value;
using runtime::ConsoleSink;

/** One problem the session saw. `kind` is "js_error" (a script or microtask threw) or "rejected".
 */
struct Report {
  std::string kind;
  /** What was running: "load", "call:<name>", "microtasks" or "apply". */
  std::string stage;
  std::string message;
  std::string stack;
  /** For "rejected": the decoder's reason name. */
  std::string reason;
};

/** A console line as one line of JSON. */
std::string console_json(std::string_view level, std::string_view text);

/** The global function JS may define to run Solid's flush at the start of a frame's pump. */
inline constexpr std::string_view kFrameHook = "__scx_frame";

/** The report as one line of JSON, the form the examples print to stderr. */
std::string report_json(const Report& report);

/**
 * A JS app on a Document: the runtime, the bridge and the frame order of plan section 2 after the
 * JS handlers have run: Solid flush, microtask drain, apply batch. It is what the examples and
 * scx-js-run share, so every failure is reported the same way.
 *
 * A script that throws, or a batch the decoder refuses, becomes a Report and the session carries
 * on: the engine tree is exactly what the last good batch left (the decoder rolls back), and the
 * app keeps running. The JS side of a refused batch has moved on, so the app should be treated as
 * broken until it is reloaded; Phase 2 adds a resync.
 *
 * The runtime and the document must outlive the session.
 */
class Session {
 public:
  static Result<std::unique_ptr<Session>> create(Runtime& runtime, tree::Document& document,
                                                 BridgeHooks hooks, ConsoleSink console,
                                                 const Clock& clock);

  Session(const Session&) = delete;
  Session& operator=(const Session&) = delete;
  Session(Session&&) = delete;
  Session& operator=(Session&&) = delete;
  ~Session() = default;

  /** Evaluates a script, then drains microtasks and applies what it committed. */
  bool load(std::string_view source, std::string_view name);

  /** Calls the global function `name` (a host handing JS an event), then drains and applies. */
  bool call(std::string_view name, std::span<const Value> args = {});

  /** Sets a global to a plain object of strings and numbers: how a host passes launch options. */
  Result<void> set_global_object(std::string_view name,
                                 std::span<const std::pair<std::string, Value>> fields);

  /**
   * Runs the timers that are due at `now`, each followed by a microtask drain (the HTML timer
   * rules, runtime/timers.h). A callback that throws is a Report and the others still run. Returns
   * how many ran; the caller then calls pump(), which is the rest of the frame order. Frame order
   * of plan section 4: input, hit-test, events, due timers, `__scx_frame`, microtask drain, apply.
   */
  std::size_t run_timers(Millis now);

  /** The earliest due time of a timer, for the window loop's deadline. */
  std::optional<Millis> next_timer() const { return timers_->next_due(); }

  /**
   * Moves a virtual clock to `target`, running the timers on the way in due order, each with its
   * own pump (headless `--at` and a script's wait). Fails, with the reason, when more than
   * kMaxTimerRuns timers run and more are due: a timer that keeps arming itself at the same time.
   */
  Result<std::size_t> advance_virtual(VirtualClock& clock, Millis target);

  /** True when JS asked for a frame (requestFrame) or the host entered JS since the last pump. */
  bool frame_wanted() const { return frame_wanted_; }

  /**
   * The start of a window frame: runs pump() only when something wants it, so a frame with no
   * events, due timers or requested work enters JS zero times. Returns false when it skipped.
   */
  bool pump_if_wanted();

  /** Drains microtasks, then applies the committed ops. Call it at the start of every frame. */
  tree::ApplyResult pump();

  /** The reports since the last call, oldest first. */
  std::vector<Report> take_reports();
  std::size_t error_count() const { return error_count_; }

  /**
   * The time spent inside the JS engine so far: scripts, called functions, the frame hook and the
   * microtask drain. It leaves out applying the batch, layout and painting, so the difference
   * between two readings is the JS part of one frame.
   */
  std::chrono::nanoseconds js_time() const { return js_time_; }

  /** How many times the host has entered the JS engine: a script, a call, the frame hook, a
   * microtask drain. A frame that makes no entry ran no JS, not even an empty hook. */
  std::uint64_t js_entries() const { return js_entries_; }

  Runtime& runtime() { return *runtime_; }
  HostBridge& bridge() { return *bridge_; }

 private:
  explicit Session(Runtime& runtime) : runtime_(&runtime) {}

  void run_timer_callback(const Object& callback, std::span<const Value> args);

  void record_error(std::string stage, const Error& error);
  void run_frame_hook();
  bool drain(std::string stage);

  Runtime* runtime_;
  std::unique_ptr<HostBridge> bridge_;
  std::unique_ptr<runtime::Timers> timers_;
  std::vector<Report> reports_;
  std::size_t error_count_ = 0;
  std::chrono::nanoseconds js_time_{0};
  std::uint64_t js_entries_ = 0;
  bool frame_wanted_ = false;
};

/** The most timers one advance_virtual may run before it is called stuck. */
inline constexpr int kMaxTimerRuns = 1000;

}  // namespace scx::js_host
