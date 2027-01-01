#pragma once

#include <cstdint>
#include <expected>
#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "scx/core/clock.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"
#include "scx/tree/pointer_router.h"

namespace scx::services {
class Provider;
}  // namespace scx::services

namespace scx::detail {

struct Flags;
class TraceWriter;

using Outcome = std::expected<void, std::string>;

/** The most timers one wait, or one `--at`, may run before it is called stuck. */
inline constexpr int kMaxTimerRuns = 1000;

/** What a --dev reload came to. */
enum class ReloadStatus : std::uint8_t {
  /** The new bundle runs on the fresh document; the old app is gone. */
  kReloaded,
  /** The new bundle failed (one report was printed): the old app still runs on its document. */
  kKept,
  /** The bundle could not be read, say while an editor replaces it: nothing changed, try again. */
  kRetry,
};

/** What a driver needs from the run it belongs to. All of it outlives the driver. */
struct DriverContext {
  tree::Document* document = nullptr;
  const Clock* clock = nullptr;
  /** The clock again when it is virtual (headless), else null. */
  VirtualClock* virtual_clock = nullptr;
  TraceWriter* trace = nullptr;
  const Flags* flags = nullptr;
  std::string scene;
  /** What answers a JS app's service calls. Null: the app has no services. */
  services::Provider* services = nullptr;
};

/**
 * What the runner drives, whatever the app is made of: a C++ view and reconciler (Runtime), or a
 * JS app (JsDriver). Headless runs, scripts and the window all go through these calls, so a
 * script's tap and a mouse click take the same steps (plan section 2, D-57).
 */
class Driver {
 public:
  Driver() = default;
  Driver(const Driver&) = delete;
  Driver& operator=(const Driver&) = delete;
  Driver(Driver&&) = delete;
  Driver& operator=(Driver&&) = delete;
  virtual ~Driver() = default;

  /** The font and window size layout needs, so a pointer can be hit-tested against fresh rects. */
  virtual void set_viewport(text::FontEngine* font, float width, float height) = 0;
  /** Builds the first tree. */
  virtual Outcome mount() = 0;
  virtual Outcome input(std::span<const tree::PointerInput> inputs) = 0;
  virtual Outcome settle() = 0;
  /** Runs the timers due by `target`, moving a virtual clock to each, then to `target`. */
  virtual Outcome advance_to(Millis target) = 0;
  /** Runs the timers that are due now, and the ones they set, until none is. */
  virtual Outcome run_until_idle() = 0;
  virtual std::optional<Millis> next_timer() const = 0;
  /** Timers that have not run or been cleared: what --drive's state step reports. */
  virtual std::size_t timer_count() const { return 0; }
  /** JS apps: calls the global function at a dotted path, then drains and applies (--drive's call
   * step). */
  virtual Outcome call(std::string_view /*function*/) {
    return std::unexpected("the app has no JS functions to call");
  }
  /** C++ apps: the size of the reconciler's handler table; empty for a JS app. */
  virtual std::optional<std::size_t> handler_count() const { return std::nullopt; }
  virtual Millis now() const = 0;
  virtual void trace(std::string_view json) const = 0;

  /**
   * One turn of the window loop, drawn or not: a JS app gets its event records, then its service
   * answers, its due timers, its frame hook, the microtask drain and the apply, all at one time.
   * A turn with nothing waiting enters JS zero times (plan section 4). A C++ app has done its work
   * when the input or the timer came.
   */
  virtual Outcome turn() { return {}; }
  /** Whether turn() has something to do now. */
  virtual bool turn_due() const { return false; }
  /** A window loop will call turn(), so input() leaves its records for it, one dispatch for all. */
  virtual void use_turns() {}
  /** The window loop's deadline passed. A JS app runs its due timers in the turn that follows. */
  virtual Outcome deadline_passed() { return advance_to(now()); }

  /** JS apps: calls the app's update function (the host-driven reactive update). */
  virtual Outcome call_update() { return std::unexpected("the app has no update function"); }
  /** JS apps: calls the update `count` times, one per frame, drawing after each; prints a line. */
  virtual Outcome bench_updates(std::uint32_t /*count*/, const std::function<void()>& /*draw*/) {
    return std::unexpected("the app has no update function");
  }
  /**
   * A --dev run, JS apps: starts the bundle again on `fresh`, an empty document the caller made
   * (D-61: a full reload into the same window and GPU device). When it returns kReloaded the old
   * app, its document's contents and everything it armed are gone and `fresh` is the app's
   * document; the caller then draws it and may free the old one.
   */
  virtual ReloadStatus reload(tree::Document& /*fresh*/) { return ReloadStatus::kKept; }
  /** Problems the app caused so far (JS errors, refused batches): a run with any exits 1. */
  virtual std::size_t error_count() const { return 0; }
  /** Entries into JS so far, for the idle checks. */
  virtual std::uint64_t js_entries() const { return 0; }

  std::uint32_t now_ms() const { return static_cast<std::uint32_t>(now()); }
};

}  // namespace scx::detail
