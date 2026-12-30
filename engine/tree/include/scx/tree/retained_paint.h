#pragma once

#include <array>
#include <cstddef>
#include <memory>
#include <string>

#include "scx/core/color.h"
#include "scx/core/nth.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/batch.h"
#include "scx/tree/damage.h"
#include "scx/tree/document.h"
#include "scx/tree/paint.h"

namespace scx::tree {

class DamageCheck;

/**
 * Everything one window keeps between frames to paint, compare and batch (D-58 F: no scene vector
 * is allocated in a steady state). One frame is: paint() into the next PaintFrame, compare() it
 * with the kept one, scene() for what to draw, then keep() or forget(). FrameRenderer and
 * scx-ops-replay both drive it, so the replay tool tests the code the window runs.
 */
class RetainedPaint {
 public:
  /** `check` turns on the checking mode: check() then verifies the marks (SCX_DAMAGE_CHECK). */
  explicit RetainedPaint(BatchMode batch = BatchMode::kAuto, bool check = false);
  ~RetainedPaint();
  RetainedPaint(const RetainedPaint&) = delete;
  RetainedPaint& operator=(const RetainedPaint&) = delete;
  RetainedPaint(RetainedPaint&&) = delete;
  RetainedPaint& operator=(RetainedPaint&&) = delete;

  /** Paints the document's tree, already laid out, into the frame that is not the kept one. */
  void paint(Document& document, text::FontEngine& font, PixelSize viewport, float scale,
             const Color& clear, bool cull);

  /** The damage of the frame just painted against the kept one: whole when none is kept. */
  PixelRect compare();

  /** What to draw for the frame just painted: the batched scene when batching pays, else its
   * tree order. Valid until the next paint(). Call it once per frame. */
  const gpu::Scene& scene();

  /**
   * The checking mode, after compare(): empty when everything holds, else a message that names the
   * check and the node, and the caller fails the frame with it. Always empty when it is off.
   */
  std::string check();

  /** The checking mode, after scene(): the batched scene is the tree-order one regrouped (the
   * check of RunBatcher::verify). Empty when it holds or the mode is off. */
  std::string check_scene();

  /** The full compare of the last check() (the incremental result when the check is off). */
  const PixelRect& full_damage() const { return full_damage_; }

  /** The document the last paint() or keep() worked on; null before the first frame and after
   * detach(). */
  const Document* document() const { return document_; }

  /** Whether a frame is kept, so the next compare() measures against it. */
  bool kept() const { return has_previous_; }

  /** The kept frame, in tree order; meaningful only while kept(). */
  const PaintFrame& kept_frame() const { return nth(frames_, current_ ^ 1U); }

  /** Whether the checking mode is on. */
  bool checking() const { return checker_ != nullptr; }

  /** What the last compare() did. */
  const DamageInfo& damage_info() const { return tracker_.info(); }

  /** The frame just painted becomes the one the next compare() measures against. The tree's marks
   * are spent. */
  void keep();

  /** The next compare() is against nothing: the window was exposed, resized or lost its picture. */
  void forget();

  /** Like forget(), for a document that is gone: nothing is written to it, and the next paint()
   * names the one to use. */
  void detach();

  /** What the last paint() did, and whether and how long scene() batched. */
  const PaintStats& stats() const { return stats_; }

 private:
  PaintFrame& current() { return nth(frames_, current_); }

  Document* document_ = nullptr;
  std::array<PaintFrame, 2> frames_;
  std::size_t current_ = 0;
  bool has_previous_ = false;
  /** batched_ is the batch of the kept frame, so it can be reused or patched. */
  bool batch_kept_ = false;
  /** scene() ran for the frame just painted. */
  bool scene_made_ = false;
  gpu::Scene batched_;
  RunBatcher batcher_;
  DamageTracker tracker_;
  PixelRect damage_;
  PixelRect full_damage_;
  BatchMode batch_;
  PaintStats stats_;
  std::unique_ptr<DamageCheck> checker_;
};

}  // namespace scx::tree
