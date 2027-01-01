#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <functional>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/clock.h"
#include "scx/core/color.h"
#include "scx/js/runtime.h"
#include "scx/js_host/session.h"
#include "scx/scx.h"
#include "scx/services/provider.h"
#include "scx/services/service.h"
#include "scx/tree/document.h"

namespace scx {

/**
 * What a JS app is, for `scx::run(JsAppSpec, argc, argv)`: the counterpart of AppSpec<State> for an
 * app whose tree comes from a JS bundle (D-61). Fill the fields, hand it to run(), and the runner
 * gives the app every flag the C++ apps have (--snap, --tree, --hit, --script, --trace, --at,
 * --bench, a window with the GPU started first), plus the JS ones in engine/scx/README.md.
 */
struct JsAppSpec {
  std::string name;
  /** The window title. Default: the name. */
  std::string title;
  /** The size --snap renders at, and the window's size when window_size is not set. */
  LogicalSize snap_size{.width = 800, .height = 500};
  std::optional<LogicalSize> window_size;
  Color background;
  std::vector<FontEntry> fonts;
  /** Side of the glyph atlas in pixels (--atlas-side overrides it). */
  std::uint32_t atlas_side = 512;
  /** The app script that sits next to the executable; --bundle overrides it. Empty: --bundle is
   * required. */
  std::filesystem::path bundle;
  /** The op buffer's size in words and the string area's size in bytes. Zero: the engine's default.
   */
  std::size_t op_words = 0;
  std::size_t string_bytes = 0;
  /** Named scenes (--scene, --list-scenes). The first one is the default. */
  std::vector<std::string> scenes;
  /** The values JS reads from `globalThis.scxLaunch`, from the scene's name. Null: none. */
  std::function<std::vector<std::pair<std::string, js::Value>>(std::string_view scene)> launch;
  /**
   * The global function the host calls for the app's reactive update, a dotted path such as
   * "scxApp.toggle" (--after-snap, --update-after-ms, --update-after-frames, --bench-updates).
   * Empty: the app has none, and those flags are refused.
   */
  std::string update_function;
  /**
   * Adds the app's C++ services (scx/services/service.h), which its JS calls with service() of
   * @scx/solid. Called once at the start of a windowed run; a headless run takes its answers from
   * --services. Null: the app has none, and pays nothing for them.
   */
  std::function<void(services::Registry&)> services;
};

/** Runs a JS app the way its flags say (engine/scx/README.md). Returns the process exit code. */
int run(const JsAppSpec& spec, int argc, char** argv);

/** One benchmarked frame: the part spent in the JS engine, and the whole frame. */
struct JsBenchFrame {
  std::int64_t js_ns = 0;
  std::int64_t frame_ns = 0;
};

/** The frames as one JSON line:
 * {"type":"bench","backend":..,"version":..,"updates":N,"jsNs":[..],"frameNs":[..]}. */
std::string bench_json(std::span<const JsBenchFrame> frames);

struct JsAppOptions {
  /** The app script made by `packages/solid/bundle.ts --app`; it expects the shared runtime layer
   * first. */
  std::filesystem::path bundle;
  std::size_t op_words = tree::kDefaultOpWords;
  std::size_t string_bytes = tree::kDefaultStringBytes;
  /** Launch options JS reads from `globalThis.scxLaunch`: strings and numbers. */
  std::vector<std::pair<std::string, js::Value>> launch;
  /** Printed before every message the app writes to stderr, such as "scx-cards-solid". */
  std::string name;
  /**
   * The dev watchdog's limit in milliseconds (D-61 Q2): one entry into JS that runs longer is
   * ended with an error. Zero: no watchdog. V8 only.
   */
  std::size_t watchdog_ms = 0;
  /** What answers the script's service calls; it must outlive the app. Null: every call fails. */
  services::Provider* services = nullptr;
};

/**
 * A JS app on a Document: a JS runtime (V8 or JavaScriptCore, whichever this build links), the
 * Host bridge, the timers and the frame order of plan section 4. The window and the font are the
 * caller's.
 *
 * Every problem JS causes (a throw, a rejected promise, a batch the decoder refuses) is printed to
 * stderr as one JSON line and counted. The tree stays what the last good batch made it, and the
 * app goes on drawing it. The caller turns error_count() into the exit status.
 *
 * Use it from one thread (D-23).
 */
class JsApp {
 public:
  /**
   * `document` and `clock` are the caller's and must outlive the app; null makes the app own a
   * Document of the sizes in `options` and a SystemClock.
   */
  static std::expected<std::unique_ptr<JsApp>, std::string> create(
      JsAppOptions options, tree::Document* document = nullptr, const Clock* clock = nullptr);

  JsApp(const JsApp&) = delete;
  JsApp& operator=(const JsApp&) = delete;
  JsApp(JsApp&&) = delete;
  JsApp& operator=(JsApp&&) = delete;
  ~JsApp();

  tree::Document& document() { return *document_; }

  /** What JS's requestFrame() calls, for a host that does not ask turn_due() before it sleeps. */
  void set_frame_requester(std::function<void()> requester) {
    frame_requester_ = std::move(requester);
  }
  /** What a JS read calls after the apply and before it looks at the tree: lay out at the window's
   * size. */
  void set_layout_sync(std::function<void()> sync) { layout_sync_ = std::move(sync); }

  /** Reads and evaluates the app script, then applies what it committed. False when it cannot be
   * read. */
  bool load(std::string& error);

  /** What reload() came to. */
  enum class Reload : std::uint8_t { kReloaded, kKept, kRetry };

  /**
   * --dev (D-61): runs the bundle again in a new runtime on `fresh`, an empty document that the
   * caller keeps alive while the app uses it. Only when the new bundle loads without a report does
   * the app switch to it, and then the old runtime, session, timers and event records are
   * destroyed; JS state is lost. A bundle that throws, loops past the watchdog or has a refused
   * first batch prints its report and leaves the old app running (kKept), as Rune's HotViewSlot
   * keeps the old view table. A bundle that cannot be read changes nothing (kRetry).
   */
  Reload reload(tree::Document& fresh);

  /** Calls `globalThis.<path>`, a dotted name such as "scxApp.update", then drains and applies. */
  void call(std::string_view path);

  /** The start of a frame: Solid's flush, the microtask drain, the batch applied. */
  tree::ApplyResult pump();

  /** The event buffer pointer input is routed into. */
  tree::EventBuffer& events() { return session_->events(); }

  /** Calls JS's dispatch once when records wait (frame order of plan section 4). */
  js_host::Dispatched dispatch_events();

  /** Applies what JS committed and lays out, so what comes next sees the writes of JS. */
  void sync();

  /** Gives JS the answers of its service calls that wait (Session::deliver_answers). */
  void deliver_answers() { session_->deliver_answers(); }

  /** A turn after its events: gives JS the service answers that wait, runs the timers due now, then
   * pump() when anything wants it. */
  void frame(Millis now);
  /** Whether a turn at `now` would enter JS: dispatch_events() or frame() has something to do. */
  bool turn_due(Millis now) const { return session_->turn_due(now); }

  /** Moves a virtual clock to `target`, running timers on the way. The error is one line. */
  std::expected<void, std::string> advance_virtual(VirtualClock& clock, Millis target);

  /** The earliest due time of a timer. */
  std::optional<Millis> next_timer() const { return session_->next_timer(); }
  std::size_t timer_count() const { return session_->pending_timers() + carried_timers_; }
  /** True when JS asked for a frame or the host entered JS since the last pump. */
  bool frame_wanted() const { return session_->frame_wanted(); }

  /**
   * Benchmark: calls `path` `count` times, one call per frame, running `draw_frame` after each
   * call, and returns the JS time and the whole time of every frame. The JS time is the time inside
   * the engine: the handler, Solid's flush, the microtask drain. Applying the batch is not in it.
   */
  std::vector<JsBenchFrame> bench_updates(std::string_view path, std::size_t count,
                                          const std::function<void()>& draw_frame);

  std::size_t error_count() const;

  /** Time inside the JS engine so far: calls made by call(), scripts, the frame hook, drains. */
  std::chrono::nanoseconds js_time() const { return session_->js_time() + call_time_; }
  /** Entries into the JS engine so far; see Session::js_entries(). */
  std::uint64_t js_entries() const { return session_->js_entries() + call_entries_; }

 private:
  explicit JsApp(JsAppOptions options);

  /** Makes the runtime and the session on `document`; load() or reload() runs the bundle in them.
   */
  std::expected<void, std::string> start(tree::Document& document);
  /** Reads the bundle and runs it. False when it cannot be read; `clean` says it ran without a
   * report. */
  bool run_bundle(std::string& error, bool& clean);
  void print_reports();

  JsAppOptions options_;
  std::unique_ptr<js::Runtime> runtime_;
  std::unique_ptr<tree::Document> owned_document_;
  tree::Document* document_ = nullptr;
  std::unique_ptr<SystemClock> owned_clock_;
  const Clock* clock_ = nullptr;
  std::function<void()> frame_requester_;
  std::function<void()> layout_sync_;
  std::unique_ptr<js_host::Session> session_;
  /** Planted bugs of the reload only (tear T4): the old app kept alive, its timer count carried,
   * and the first bundle text run again. Always empty or zero in a build without them. */
  std::unique_ptr<js::Runtime> zombie_runtime_;
  std::unique_ptr<js_host::Session> zombie_session_;
  std::size_t carried_timers_ = 0;
  std::string first_source_;
  std::size_t call_errors_ = 0;
  std::chrono::nanoseconds call_time_{0};
  std::uint64_t call_entries_ = 0;
};

}  // namespace scx
