#include "js_driver.h"

#include <chrono>
#include <cstdlib>
#include <format>
#include <iostream>
#include <memory>
#include <string_view>
#include <vector>

#include "flags.h"
#include "scx/core/planted.h"
#include "scx/js_app.h"
#include "scx/reload_handoff.h"
#include "scx/tree/dump.h"
#include "scx/tree/pointer_router.h"
#include "scx/tree/reason.h"
#include "trace.h"

namespace scx::detail {

namespace {

/** What the watchdog's limit is when --dev asks for it and no environment says otherwise. */
constexpr std::size_t kDefaultWatchdogMs = 5000;

/** The hook a reload calls: nothing in Phase 2, or the E2E probe when SCX_DEV_HANDOFF_PROBE=1. */
std::shared_ptr<ReloadHandoff> handoff_hook() {
  // SAFETY of getenv: read once per run, on the main thread, before any other thread exists.
  const char* probe = std::getenv("SCX_DEV_HANDOFF_PROBE");

  if (probe != nullptr && std::string_view(probe) == "1") return make_probe_handoff();

  return make_empty_handoff();
}

class JsDriver final : public Driver {
 public:
  JsDriver(std::unique_ptr<JsApp> app, const DriverContext& context, std::string update)
      : app_(std::move(app)),
        clock_(context.clock),
        virtual_clock_(context.virtual_clock),
        trace_(context.trace),
        update_(std::move(update)),
        handoff_(handoff_hook()) {}

  void set_viewport(text::FontEngine* font, float width, float height) override {
    font_ = font;
    width_ = width;
    height_ = height;
    // A JS read of the tree first applies what JS wrote, then lays out at the window's size.
    app_->set_layout_sync([this] {
      if (font_ != nullptr) app_->document().update_layout(*font_, width_, height_);
    });
  }

  Outcome mount() override {
    std::string error;

    if (!app_->load(error)) return std::unexpected(error);

    return {};
  }

  Outcome input(std::span<const tree::PointerInput> inputs) override {
    // What JS wrote and the window's layout first, so the hit test sees the tree JS meant.
    app_->sync();

    for (const tree::PointerInput& in : inputs) {
      const tree::Routed routed =
          router_.route(app_->document().tree(), app_->document().live_slots(), in, app_->events());

      trace_input(in, routed);
    }

    // A window serves the records in its next frame, one dispatch for all of them; a script or a
    // headless run has no next frame, so it dispatches now.
    if (invalidate_) {
      invalidate_();

      return {};
    }

    return settle();
  }

  Outcome settle() override {
    dispatch_pending();

    // As a window frame does (JsApp::frame): dispatched records and requestFrame() want a pump, and
    // input that did neither enters JS zero times.
    if (app_->frame_wanted()) trace_batch(app_->pump());

    return {};
  }

  Outcome advance_to(Millis target) override {
    if (virtual_clock_ != nullptr) return app_->advance_virtual(*virtual_clock_, target);
    app_->frame(target);

    return {};
  }

  Outcome run_until_idle() override { return advance_to(clock_->now()); }

  std::optional<Millis> next_timer() const override { return app_->next_timer(); }
  std::size_t timer_count() const override { return app_->timer_count(); }

  Outcome call(std::string_view function) override {
    const std::size_t before = app_->error_count();

    app_->call(function);

    if (app_->error_count() == before) return {};

    return std::unexpected(std::format("{} reported an error (the report is on stderr)", function));
  }
  Millis now() const override { return clock_->now(); }

  void trace(std::string_view json) const override {
    if (trace_ != nullptr) trace_->line(json);
  }

  Outcome frame_begin() override {
    dispatch_pending();
    app_->frame(clock_->now());

    return {};
  }

  void set_invalidate(const std::function<void()>& invalidate) override {
    invalidate_ = invalidate;
    app_->set_frame_requester(invalidate);
  }

  Outcome deadline_passed() override {
    // The frame this asks for runs the due timers, in the order of plan section 4.
    if (invalidate_) invalidate_();

    return {};
  }

  Outcome call_update() override {
    app_->call(update_);

    return {};
  }

  Outcome bench_updates(std::uint32_t count, const std::function<void()>& draw) override {
    const auto frames = app_->bench_updates(update_, count, draw);

    std::cout << bench_json(frames) << '\n';

    return {};
  }

  ReloadStatus reload(tree::Document& fresh) override {
    const auto started = std::chrono::steady_clock::now();
    // Taken before anything is torn down; a reload that fails drops it unused.
    const std::vector<HandoffEntry> saved = handoff_->save(app_->document());
    const JsApp::Reload done = app_->reload(fresh);

    const auto elapsed = std::chrono::steady_clock::now() - started;
    const double load_ms = std::chrono::duration<double, std::milli>(elapsed).count();
    const char* status = done == JsApp::Reload::kReloaded ? "reloaded" : "kept";

    if (done == JsApp::Reload::kRetry) return ReloadStatus::kRetry;

    trace(std::format(R"({{"type":"reload","t":{},"status":"{}","loadMs":{:.2f}}})", now_ms(),
                      status, load_ms));

    if (done != JsApp::Reload::kReloaded) return ReloadStatus::kKept;

    // The old app's press, and every record it had, belong to a tree that is gone.
    if (!planted::active(planted::kReloadKeepsRouter)) router_ = tree::PointerRouter();
    const std::size_t restored = handoff_->restore(app_->document(), saved);

    trace(std::format(R"({{"type":"handoff","t":{},"saved":{},"restored":{}}})", now_ms(),
                      saved.size(), restored));

    return ReloadStatus::kReloaded;
  }

  std::size_t error_count() const override { return app_->error_count(); }
  std::uint64_t js_entries() const override { return app_->js_entries(); }

 private:
  std::string key_of(std::uint32_t index) const {
    const tree::Node* node = app_->document().tree().node(index);
    const std::string* key = node != nullptr ? node->props.str(tree::PropId::kKey) : nullptr;

    return key != nullptr ? tree::json_string(*key) : "null";
  }

  void trace_input(const tree::PointerInput& input, const tree::Routed& routed) const {
    if (trace_ == nullptr) return;
    const char* kind = "pointer_cancel";

    if (input.kind == tree::PointerInput::Kind::kDown) kind = "pointer_down";

    if (input.kind == tree::PointerInput::Kind::kUp) kind = "pointer_up";

    const std::string hit = routed.hit ? std::format(R"({{"id":{},"key":{}}})", routed.hit->id,
                                                     key_of(routed.hit->index))
                                       : "null";

    trace(
        std::format(R"({{"type":"input","t":{},"kind":"{}","x":{},"y":{},"hit":{},"records":{}}})",
                    input.time_ms, kind, input.x, input.y, hit, routed.records));
  }

  /** One `batch` line, as the C++ reconciler's: what JS wrote since the last one, when it wrote
   * anything. */
  void trace_batch(const tree::ApplyResult& batch) const {
    if (trace_ == nullptr || batch.stats.ops == 0) return;

    trace(std::format(
        R"({{"type":"batch","t":{},"status":"{}","frame_seq":{},"total":{},"ops":{{{}}},"reason":"{}"}})",
        now_ms(), batch.status == tree::ApplyStatus::kApplied ? "applied" : "refused",
        batch.frame_seq, batch.stats.ops, batch_ops(batch.stats), tree::reason_name(batch.reason)));
  }

  /** Traces the waiting records, then runs the one JS dispatch they get. */
  void dispatch_pending() {
    if (trace_ != nullptr) {
      for (const tree::EventRecord& record : app_->events().peek()) {
        const tree::Tree::Resolved found = app_->document().tree().resolve(record.id);

        const std::string key =
            found.status == tree::Tree::Lookup::kOk ? key_of(found.index) : "null";

        trace(std::format(R"({{"type":"event","t":{},"kind":"{}","id":{},"key":{},"x":{},"y":{}}})",
                          record.time_ms, tree::event_kind_name(record.kind), record.id, key,
                          record.x, record.y));
      }
    }

    const js_host::Dispatched done = app_->dispatch_events();

    if (done.records != 0 || done.dropped != 0) {
      trace(std::format(
          R"({{"type":"dispatch","t":{},"records":{},"dropped":{},"eventsDropped":{}}})", now_ms(),
          done.records, done.dropped, done.stale));
    }
  }

  std::unique_ptr<JsApp> app_;
  tree::PointerRouter router_;
  const Clock* clock_;
  VirtualClock* virtual_clock_;
  TraceWriter* trace_;
  std::string update_;
  std::shared_ptr<ReloadHandoff> handoff_;
  std::function<void()> invalidate_;
  text::FontEngine* font_ = nullptr;
  float width_ = 0;
  float height_ = 0;
};

}  // namespace

std::size_t watchdog_limit(const Flags& flags) {
  // SAFETY of getenv: read once per run, on the main thread, before any other thread exists.
  const char* text = std::getenv("SCX_WATCHDOG_MS");
  const std::string_view given = text != nullptr ? std::string_view(text) : std::string_view();

  if (!given.empty()) return static_cast<std::size_t>(std::strtoull(text, nullptr, 10));

  return flags.dev ? kDefaultWatchdogMs : 0;
}

std::expected<std::unique_ptr<Driver>, std::string> make_js_driver(
    const AppConfig& config, const DriverContext& context,
    std::vector<std::pair<std::string, js::Value>> launch) {
  const Flags& flags = *context.flags;

  JsAppOptions options{
      .bundle = flags.bundle.value_or(config.bundle),
      .launch = std::move(launch),
      .name = config.name,
      .watchdog_ms = watchdog_limit(flags),
  };

  if (options.bundle.empty()) {
    return std::unexpected("this app has no script: give --bundle PATH");
  }

  auto app = JsApp::create(std::move(options), context.document, context.clock);

  if (!app) return std::unexpected(app.error());

  return std::unique_ptr<Driver>(
      std::make_unique<JsDriver>(std::move(*app), context, config.update_function));
}

}  // namespace scx::detail
