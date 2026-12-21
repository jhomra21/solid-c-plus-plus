#pragma once

#include <cstdint>
#include <expected>
#include <optional>
#include <span>
#include <string>

#include "driver.h"
#include "scx/core/clock.h"
#include "scx/scx.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"
#include "scx/tree/event_buffer.h"
#include "scx/tree/pointer_router.h"
#include "scx/tree/reconcile.h"
#include "trace.h"

namespace scx::detail {

/**
 * One running app: its state (through AppInstance), the document, the reconciler that keeps the
 * document equal to the view, the one input path and the timers. Headless runs and windows drive
 * it the same way, which is why a script's tap and a mouse click take the same steps (plan
 * section 2, D-57):
 *
 *   input -> hit-test -> event records -> handlers -> one view call -> diff -> one batch
 *
 * A step that fails (a refused batch, a view that changed state) returns the reason and leaves the
 * document, and the reconciler's picture of it, as the last applied batch left them.
 */
class Runtime : public Driver {
 public:
  Runtime(tree::Document* document, AppInstance* app, const Clock* clock,
          VirtualClock* virtual_clock, TraceWriter* trace);

  /** The font and window size layout needs, so a pointer can be hit-tested against fresh rects. */
  void set_viewport(text::FontEngine* font, float width, float height) override;

  /** Builds the first tree and runs the app's start function. */
  Outcome mount() override;

  /** Routes each input, then runs the handlers it caused and, if state changed, one rebuild. */
  Outcome input(std::span<const tree::PointerInput> inputs) override;

  /** Runs the handlers of waiting records and rebuilds if the state changed. */
  Outcome settle() override;

  /** Runs the timers due by `target` in order, moving a virtual clock to each, then to `target`. */
  Outcome advance_to(Millis target) override;

  /** Runs the timers that are due now, and the ones they set, until none is. */
  Outcome run_until_idle() override;

  std::optional<Millis> next_timer() const override { return app_->core.next_due(); }
  std::size_t timer_count() const override { return app_->core.timers.size(); }
  std::optional<std::size_t> handler_count() const override { return reconciler_.handler_count(); }
  Millis now() const override { return clock_->now(); }
  std::uint32_t view_calls() const { return views_; }
  const tree::Document& document() const { return *document_; }
  void trace(std::string_view json) const override;

 private:
  Outcome rebuild();
  Outcome dispatch();
  Outcome fire_next_timer(Millis limit, bool& fired);
  void trace_input(const tree::PointerInput& input, const tree::Routed& routed) const;
  void trace_batch(const tree::UpdateResult& update) const;
  std::string key_of(std::uint32_t index) const;

  tree::Document* document_;
  AppInstance* app_;
  const Clock* clock_;
  VirtualClock* virtual_clock_;
  TraceWriter* trace_;
  tree::Reconciler reconciler_;
  tree::EventBuffer events_;
  tree::PointerRouter router_;
  text::FontEngine* font_ = nullptr;
  float width_ = 0;
  float height_ = 0;
  std::uint32_t views_ = 0;
};

}  // namespace scx::detail
