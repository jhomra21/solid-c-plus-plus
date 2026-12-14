#pragma once

#include <cstdint>
#include <vector>

#include "scx/gpu/renderer.h"

namespace scx::tree {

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

/**
 * What changed on screen between two frames (D-57, Q2). It compares the scene one frame draws with
 * the scene of the last frame it was given, in draw order, and returns the union of the bounds of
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
  /**
   * The damage of `scene` against the scene given to the last keep(). The whole viewport when
   * there is none, when the viewport or the clear color differ, or after forget(). Empty when the
   * two scenes would draw the same picture.
   */
  PixelRect compare(const gpu::Scene& scene);

  /** Makes `scene` the one the next compare() measures against. */
  void keep(gpu::Scene&& scene);

  /** The next compare() reports the whole viewport: the window was exposed, resized or lost. */
  void forget() { has_previous_ = false; }

 private:
  /** Marks in removed_ and added_ only what the shortest edit script between the middles changes.
   */
  void keep_order(const gpu::Scene& scene, std::size_t head, std::size_t gone, std::size_t came);

  gpu::Scene previous_;
  bool has_previous_ = false;
  // PERF: scratch kept between frames so a steady-state compare allocates nothing (D-58 F).
  std::vector<DrawRef> before_;
  std::vector<DrawRef> after_;
  std::vector<char> removed_;
  std::vector<char> added_;
  std::vector<int> trace_;
};

/** The whole viewport as a rect. */
PixelRect whole(PixelSize viewport);

}  // namespace scx::tree
