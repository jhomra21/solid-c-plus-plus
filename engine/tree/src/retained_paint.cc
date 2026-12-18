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

  damage_ = document_ != nullptr ? tracker_.compare(previous, current(), document_->tree())
                                 : tracker_.compare_full(previous, current());

  return damage_;
}

std::string RetainedPaint::check() {
  full_damage_ = damage_;

  if (checker_ == nullptr || !has_previous_ || document_ == nullptr) return {};
  const PaintFrame& previous = nth(frames_, current_ ^ 1U);

  if (std::string problem = checker_->unmarked(document_->tree(), previous, current());
      !problem.empty()) {
    return problem;
  }

  std::string problem = checker_->damage(previous, current(), damage_);
  full_damage_ = checker_->full();

  return problem;
}

const gpu::Scene& RetainedPaint::scene() {
  const gpu::Scene& order = current().order;

  stats_.batched = false;
  stats_.batch_how = BatchHow::kNone;
  stats_.batch_ns = 0;
  scene_made_ = true;
  stats_.runs_after = stats_.runs_before;

  const bool batch = batch_ == BatchMode::kOn ||
                     (batch_ == BatchMode::kAuto &&
                      batching_pays(stats_.runs_before, order.rects.size() + order.glyphs.size()));

  if (!batch) {
    batch_kept_ = false;

    return order;
  }

  const auto started = std::chrono::steady_clock::now();

  // The kept batch is the one of the kept frame, and the compare says how this frame differs.
  BatchHow how = BatchHow::kRebuilt;

  if (batch_kept_ && has_previous_ && tracker_.same_shape()) {
    if (tracker_.changed().empty()) {
      how = BatchHow::kReused;
    } else if (batcher_.patch(order, tracker_.changed(), batched_)) {
      how = BatchHow::kPatched;
    }
  }

  if (how == BatchHow::kRebuilt) batcher_.batch(order, batched_);
  batch_kept_ = true;
  stats_.batch_how = how;
  stats_.batched = true;
  stats_.runs_after = static_cast<std::uint32_t>(batched_.runs.size());
  stats_.batch_ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
                        std::chrono::steady_clock::now() - started)
                        .count();

  return batched_;
}

std::string RetainedPaint::check_scene() {
  if (checker_ == nullptr || !stats_.batched) return {};

  return batcher_.verify(current().order, batched_);
}

void RetainedPaint::keep() {
  // A frame kept without a scene() (nothing to draw) leaves the batch of an older frame behind.
  if (!scene_made_) batch_kept_ = false;
  scene_made_ = false;
  has_previous_ = true;
  current_ ^= 1U;

  if (document_ != nullptr) document_->clear_paint_marks();
}

void RetainedPaint::forget() {
  has_previous_ = false;
  batch_kept_ = false;
  scene_made_ = false;

  // Nothing is compared against the next frame, so the marks made so far have no use.
  if (document_ != nullptr) document_->clear_paint_marks();
}

void RetainedPaint::detach() {
  document_ = nullptr;
  forget();
}

}  // namespace scx::tree
