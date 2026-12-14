#pragma once

#include <string>
#include <vector>

#include "dirty_runs.h"
#include "draw_items.h"
#include "scx/tree/damage.h"
#include "scx/tree/paint.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * The checking mode of the incremental damage (the plan's section 4.6). It only reads: the frame
 * keeps the result the engine computed, and a problem is returned as a message for the caller to
 * fail the frame with. It may allocate, and it is off in every timed run.
 */
class DamageCheck {
 public:
  /**
   * The invariant behind the marks: the instances outside the dirty runs of both frames are the
   * same sequence, byte for byte. A change nothing marked shows up here, and it does not depend on
   * the compare that is being checked. Empty when it holds.
   */
  std::string unmarked(const Tree& tree, const PaintFrame& previous, const PaintFrame& current);

  /**
   * The incremental damage `got` against the full compare of the same frames: it is empty exactly
   * when the full one is, and it holds every instance that is in one frame and not in the other
   * (counted as a multiset of bytes). Empty when both hold.
   */
  std::string damage(const PaintFrame& previous, const PaintFrame& current, const PixelRect& got);

  /** The full compare of the frames of the last damage() call. */
  const PixelRect& full() const { return full_rect_; }

 private:
  DamageTracker full_;
  PixelRect full_rect_;
  DirtyRuns dirty_;
  std::vector<DirtyRun> before_runs_;
  std::vector<DirtyRun> after_runs_;
  Order before_;
  Order after_;
};

}  // namespace scx::tree
