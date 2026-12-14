#pragma once

#include <cstdint>
#include <vector>

#include "scx/tree/damage.h"
#include "scx/tree/paint.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** A maximal range of draw positions that something marked, in one frame. */
struct DirtyRun {
  std::uint32_t first = 0;  // position in draw order
  std::uint32_t count = 0;
  std::uint32_t clean_before = 0;  // first minus the dirty instances before it
  std::uint32_t run_first = 0;     // where to start walking Scene::runs
  std::uint32_t rect_first = 0;    // rects before it; the glyphs before it are first - rect_first
};

static_assert(sizeof(DirtyRun) == 20);

/** Appends the draw refs of `run` to `out`, in draw order, walking `scene.runs`. */
void dirty_items(const gpu::Scene& scene, const DirtyRun& run, std::vector<DrawRef>& out);

/**
 * Whether the marks can tell what changed between two frames: the tree has not lost track of them
 * (a rollback, the cap, the start), the atlas was not emptied, and nothing else that decides the
 * instances (viewport, clear color, scale, cull) differs. Otherwise the full compare is the answer.
 */
bool marks_cover(const Tree& tree, const PaintFrame& previous, const PaintFrame& current);

/**
 * The ranges of draw order a frame must treat as changed: every slot the tree marked, and every
 * node that read a live slot in either frame (their values change with no op). The same slots, in
 * each frame's own spans, give each frame's runs; everything outside them is the same sequence in
 * both frames unless a mutation forgot to mark.
 */
class DirtyRuns {
 public:
  DirtyRuns();

  void collect(const Tree& tree, const PaintFrame& previous, const PaintFrame& current);

  /** \`frame\`'s dirty runs, sorted by position and merged where they touch or nest. */
  void runs_of(const PaintFrame& frame, std::vector<DirtyRun>& out);

 private:
  struct Marked {
    std::uint32_t slot = 0;
    PaintMark kind = PaintMark::kSelf;
  };

  void add_live(const Tree& tree, const PaintFrame& frame);

  std::vector<Marked> marked_;
  std::vector<DirtyRun> raw_;
};

}  // namespace scx::tree
