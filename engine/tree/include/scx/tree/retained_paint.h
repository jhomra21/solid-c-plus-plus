#pragma once

#include <array>
#include <cstddef>

#include "scx/core/color.h"
#include "scx/core/nth.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/batch.h"
#include "scx/tree/damage.h"
#include "scx/tree/document.h"
#include "scx/tree/paint.h"

namespace scx::tree {

/**
 * Everything one window keeps between frames to paint, compare and batch (D-58 F: no scene vector
 * is allocated in a steady state). One frame is: paint() into the next PaintFrame, compare() it
 * with the kept one, scene() for what to draw, then keep() or forget(). FrameRenderer and
 * scx-ops-replay both drive it, so the replay tool tests the code the window runs.
 */
class RetainedPaint {
 public:
  explicit RetainedPaint(BatchMode batch = BatchMode::kAuto) : batch_(batch) {}

  /** Paints the document's tree, already laid out, into the frame that is not the kept one. */
  void paint(Document& document, text::FontEngine& font, PixelSize viewport, float scale,
             const Color& clear, bool cull);

  /** The damage of the frame just painted against the kept one: whole when none is kept. */
  PixelRect compare();

  /** What to draw for the frame just painted: the batched scene when batching pays, else its
   * tree order. Valid until the next paint(). Call it once per frame. */
  const gpu::Scene& scene();

  /** The frame just painted becomes the one the next compare() measures against. */
  void keep();

  /** The next compare() is against nothing: the window was exposed, resized or lost its picture. */
  void forget() { has_previous_ = false; }

  /** What the last paint() did, and whether and how long scene() batched. */
  const PaintStats& stats() const { return stats_; }

 private:
  PaintFrame& current() { return nth(frames_, current_); }

  std::array<PaintFrame, 2> frames_;
  std::size_t current_ = 0;
  bool has_previous_ = false;
  gpu::Scene batched_;
  RunBatcher batcher_;
  DamageTracker tracker_;
  BatchMode batch_;
  PaintStats stats_;
};

}  // namespace scx::tree
