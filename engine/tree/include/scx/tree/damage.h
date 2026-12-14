#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

#include "scx/gpu/renderer.h"
#include "scx/tree/paint.h"
#include "scx/tree/tree.h"

namespace scx::tree {

struct Bounds;

/** A rectangle of whole device pixels, origin top left. A zero width or height is empty. */
struct PixelRect {
  std::int32_t x = 0;
  std::int32_t y = 0;
  std::int32_t width = 0;
  std::int32_t height = 0;

  bool empty() const { return width <= 0 || height <= 0; }
  bool operator==(const PixelRect&) const = default;
};

/** One instance of a scene, named by its list and its index. */
struct DrawRef {
  std::uint32_t index = 0;
  bool glyph = false;
};

/** What the last compare did, for the bench and the tests. */
struct DamageInfo {
  /** The full compare ran (or there was nothing to compare against). */
  bool full = false;
  /** There was nothing to compare against, or the viewport or clear color differed: the whole
   * viewport. */
  bool whole = false;
  /** Slots the tree marked since the last kept frame. */
  std::uint32_t marked = 0;
  /** Dirty runs in the frame just painted. */
  std::uint32_t runs = 0;
  /** Instances put into a pairwise or full comparison, both frames together. */
  std::uint32_t compared = 0;
};

/**
 * What changed on screen between two frames (D-57, Q2). It compares the tree-order scene of a frame
 * with the one of the frame before, in draw order, and returns the union of the bounds of
 * every instance that is not the same in both: an instance that was added, removed, moved, changed
 * or whose place in the draw order changed. Painting reads props, live slots, transforms and clips
 * to make the instances, so a change of any of them shows up here without a list of its own.
 *
 * The bounds are in device pixels and rounded outward: an instance reaches one pixel past its box
 * for the antialiased edge, a shadow three sigma more (the shader's own quad, shaders.cc), and a
 * clipped instance only as far as its clip. The result is cut to the viewport. A value that is not
 * a finite number gives the whole viewport, the safe answer.
 *
 * It is exact in this sense: a pixel outside the returned rect is drawn by the same instances in
 * the same order in both frames, so it has the same color. Frames are still drawn whole.
 */
class DamageTracker {
 public:
  DamageTracker();
  ~DamageTracker();
  DamageTracker(const DamageTracker&) = delete;
  DamageTracker& operator=(const DamageTracker&) = delete;
  DamageTracker(DamageTracker&&) = delete;
  DamageTracker& operator=(DamageTracker&&) = delete;

  /**
   * The damage of `current` against `previous`. The whole viewport when there is no previous
   * frame (null: the first one, or the window was exposed, resized or lost) or when the viewport or
   * the clear color differ. Empty when the two would draw the same picture.
   *
   * It compares only what the tree's marks and the live nodes say may differ (the plan's 4.4):
   * the dirty runs of the two frames are paired by the number of unmarked instances before them,
   * and each pair is diffed alone. Everything outside them is the same sequence in both frames, by
   * the marks' invariant (tree.h, PaintMark). When the marks cannot tell (marks_cover) or the dirty
   * runs cover more than half of a frame, it runs the full compare.
   */
  PixelRect compare(const PaintFrame* previous, const PaintFrame& current, const Tree& tree);

  /** The compare of every instance of both frames, with no marks: what compare() must stay inside.
   */
  PixelRect compare_full(const PaintFrame* previous, const PaintFrame& current);

  /** What the last compare() did. */
  const DamageInfo& info() const { return info_; }

  /**
   * Whether the last compare() found the two frames to have the same instances in the same
   * places but for those at changed(): every dirty run has a partner of the same length, and each
   * instance that differs is of the same kind (rect or glyph) as before. False after a full
   * compare.
   */
  bool same_shape() const { return same_shape_; }

  /** The draw positions of the instances that differ, ascending, when same_shape(). Empty: none. */
  std::span<const std::uint32_t> changed() const { return changed_; }

 private:
  struct Incremental;

  /** Marks in removed_ and added_ only what the shortest edit script between the middles changes.
   */
  void keep_order(const gpu::Scene& previous, const gpu::Scene& scene, std::size_t head,
                  std::size_t gone, std::size_t came);

  /** The damage of the dirty runs of both frames, paired by the unmarked instances before them. */
  PixelRect compare_pairs(const gpu::Scene& previous, const gpu::Scene& scene);

  /** The bounds of what differs between two paired dirty runs (before_ and after_ hold their
   * items, `first` is where the run starts in draw order). */
  void add_pair(Bounds& into, const gpu::Scene& previous, const gpu::Scene& scene,
                std::uint32_t first);

  /** Updates same_shape_ and changed_ with a pair that starts at draw position `first`. */
  void note_changes(const gpu::Scene& previous, const gpu::Scene& scene, std::uint32_t first);

  // PERF: scratch kept between frames so a steady-state compare allocates nothing (D-58 F).
  std::vector<DrawRef> before_;
  std::vector<DrawRef> after_;
  std::vector<char> removed_;
  std::vector<char> added_;
  std::vector<int> trace_;
  std::unique_ptr<Incremental> inc_;
  std::vector<std::uint32_t> changed_;
  bool same_shape_ = false;
  DamageInfo info_;
};

/** The whole viewport as a rect. */
PixelRect whole(PixelSize viewport);

}  // namespace scx::tree
