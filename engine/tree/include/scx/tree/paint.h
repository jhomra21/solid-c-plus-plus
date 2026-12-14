#pragma once

#include <cstdint>
#include <vector>

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/batch.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** How the batched scene of a frame was made: from nothing, by changing a few instances of the one
 * kept from the frame before, or not at all. kNone: the frame was not batched. */
enum class BatchHow : std::uint8_t { kNone, kRebuilt, kPatched, kReused };

/** What one paint did. Nodes are counted by their own drawing: a fill, a text, or both. */
struct PaintStats {
  /** Nodes walked, drawn or not; the nodes inside a skipped subtree are not counted. */
  std::uint32_t visited = 0;
  /** Nodes that have something of their own to draw and whose drawing was skipped as off-window. */
  std::uint32_t culled = 0;
  /** Nodes that have something of their own to draw and drew it (or tried to). */
  std::uint32_t emitted = 0;
  /** Subtrees skipped whole because their cached bounds are off the window. */
  std::uint32_t skipped = 0;
  /** Nodes inside those subtrees. visited + skipped_nodes is every node paint reaches. */
  std::uint32_t skipped_nodes = 0;
  /** Instances in the scene. */
  std::uint32_t rects = 0;
  std::uint32_t glyphs = 0;
  /** Draw runs (rect/glyph switches) in tree order, and in the scene paint returned. */
  std::uint32_t runs_before = 0;
  std::uint32_t runs_after = 0;
  /** Whether the batcher ran this frame (runs_after equals runs_before when it did not). */
  bool batched = false;
  BatchHow batch_how = BatchHow::kNone;
  /** Time spent in the batcher, zero when it did not run. */
  std::int64_t batch_ns = 0;
};

/**
 * Where one node's subtree landed in a tree-order scene. A subtree is one contiguous range in
 * Scene::rects, one in Scene::glyphs and one in draw order, because paint is a pre-order walk. All
 * zero: not painted this frame.
 */
struct NodeSpan {
  std::uint32_t rect_first = 0;  // subtree range in Scene::rects
  std::uint32_t rect_end = 0;
  std::uint32_t glyph_first = 0;  // subtree range in Scene::glyphs
  std::uint32_t glyph_end = 0;
  std::uint32_t run_first = 0;  // index of the first draw run that can hold its instances
  std::uint32_t own = 0;        // its own instances: the first `own` of the subtree in draw order
};

static_assert(sizeof(NodeSpan) == 24);

/** One painted frame in tree order, never batched. Its vectors are reused from frame to frame. */
struct PaintFrame {
  gpu::Scene order;
  /** Indexed by slot, sized Tree::slot_count() at the paint. */
  std::vector<NodeSpan> spans;
  /** Visited nodes that have a binding: they are marked every frame (live slots have no version).
   */
  std::vector<std::uint32_t> live;
  /** The glyph atlas was emptied while painting, so every glyph's uv may differ from last frame. */
  bool atlas_reset = false;
  /** The inputs besides the tree that decide what the instances are. */
  float scale = 1;
  bool cull = true;
};

struct PaintOptions {
  /** Skip a node's own drawing when its box, with its text ink, is outside the window. */
  bool cull = true;
  /** Filled in when not null. The batch fields stay as RetainedPaint sets them. */
  PaintStats* stats = nullptr;
};

/**
 * Turns a laid-out tree into the scene one frame draws, in tree order, into `frame` (D-58 F: its
 * vectors are cleared, not freed). It reads the tree and nothing else (D-23). Nodes are walked
 * parent first, children in order, and every fill and every text becomes an instance in that
 * order, so a node painted later covers an earlier one, text included. RetainedPaint regroups the
 * instances (batch.h) when that pays, so that overlapping ones keep that order and the rest share
 * draw calls.
 * "scale" is device pixels per logical point.
 *
 * These paint props are read here and never by layout, so they can change every frame with no
 * layout and no op: translate_x and translate_y shift a node and its subtree, scale (scale_x,
 * scale_y) about origin_x and origin_y scales it (transform.h; 0 draws nothing, a negative value
 * mirrors), fill_level cuts the fill from the top. `clip` cuts a node's descendants (and a text
 * element's own glyphs) to its transformed box, intersected with the clips above it; the instances
 * carry the clip rectangle and its radius. Each can be bound to a live slot (BIND_LIVE), and the
 * slot's value (slot * scale + offset) then replaces the prop's.
 *
 * Culling (D-46): each node's own absolute box (parent offset, rect, translate) is tested against
 * the window, and for text the box grows by the font's ink bounds and by an upper bound on the
 * line's advance, since a line can be wider than its box. A node outside is not drawn, and its
 * children are still walked, so a child that overflows it or is translated into view is drawn.
 * The test comes before any text is shaped. A subtree that lies outside the clip in force is
 * skipped too.
 *
 * Whole subtrees are skipped too: each node caches the reach of its own drawing and all its
 * descendants' (SubtreeBounds in tree.h), in its own space before its own translate. Paint applies
 * the node's current translate, live or static, to the cached reach and skips the subtree when
 * all of it is off the window. A child with a live translate is not in its parent's bounds, and
 * its ancestors are always walked (the walk then skips each static child). Only a change to the
 * tree clears bounds, along one path, and paint makes them again; a frame with no change makes
 * none. Text lines come from the font engine's cache; if the glyph atlas was emptied while
 * painting, the frame is painted once more.
 */
void paint(const Tree& tree, const LiveSlots& live, text::FontEngine& font, PixelSize viewport,
           float scale, const Color& clear, PaintFrame& frame, const PaintOptions& options = {});

}  // namespace scx::tree
