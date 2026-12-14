#include "scx/tree/retained_paint.h"

#include <chrono>

#include "damage_check.h"
#include "scx/core/nth.h"

namespace scx::tree {

RetainedPaint::RetainedPaint(BatchMode batch, bool check)
    : batch_(batch), checker_(check ? std::make_unique<DamageCheck>() : nullptr) {}

RetainedPaint::~RetainedPaint() = default;

void RetainedPaint::paint(Document& document, text::FontEngine& font, PixelSize viewport,
                          float scale, const Color& clear, bool cull) {
  document_ = &document;
  tree::paint(document.tree(), document.live_slots(), font, viewport, scale, clear, current(),
              {.cull = cull, .stats = &stats_});
}

PixelRect RetainedPaint::compare() {
  const PaintFrame* previous = has_previous_ ? &nth(frames_, current_ ^ 1U) : nullptr;

  return tracker_.compare(previous, current());
}

std::string RetainedPaint::check() {
  if (checker_ == nullptr || !has_previous_ || document_ == nullptr) return {};

  return checker_->unmarked(document_->tree(), nth(frames_, current_ ^ 1U), current());
}

const gpu::Scene& RetainedPaint::scene() {
  const gpu::Scene& order = current().order;

  stats_.batched = false;
  stats_.batch_ns = 0;
  stats_.runs_after = stats_.runs_before;

  const bool batch = batch_ == BatchMode::kOn ||
                     (batch_ == BatchMode::kAuto &&
                      batching_pays(stats_.runs_before, order.rects.size() + order.glyphs.size()));

  if (!batch) return order;
  const auto started = std::chrono::steady_clock::now();

  batcher_.batch(order, batched_);
  stats_.batched = true;
  stats_.runs_after = static_cast<std::uint32_t>(batched_.runs.size());
  stats_.batch_ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
                        std::chrono::steady_clock::now() - started)
                        .count();

  return batched_;
}

void RetainedPaint::keep() {
  has_previous_ = true;
  current_ ^= 1U;

  if (document_ != nullptr) document_->clear_paint_marks();
}

void RetainedPaint::forget() {
  has_previous_ = false;

  // Nothing is compared against the next frame, so the marks made so far have no use.
  if (document_ != nullptr) document_->clear_paint_marks();
}

}  // namespace scx::tree
