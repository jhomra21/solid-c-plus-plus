#pragma once

#include <algorithm>
#include <cstdint>
#include <span>
#include <vector>

#include "bounds.h"
#include "scx/gpu/renderer.h"
#include "scx/tree/damage.h"

namespace scx::tree {

/** The same instance, bit for bit. Padding-free trivially copyable structs (instance.h). */
template <typename Instance>
bool same_bytes(const Instance& a, const Instance& b) {
  // SAFETY: both are trivially copyable and have no padding (static_asserts in instance.h).
  const auto left = std::as_bytes(std::span(&a, 1));
  const auto right = std::as_bytes(std::span(&b, 1));

  return std::equal(left.begin(), left.end(), right.begin());
}

using Order = std::vector<DrawRef>;

/** The instances in draw order: the runs when there are some, else all rects and then all glyphs.
 */
void draw_order(const gpu::Scene& scene, Order& out);

bool same_item(const gpu::Scene& a, DrawRef x, const gpu::Scene& b, DrawRef y);

void add_item(Bounds& into, const gpu::Scene& scene, DrawRef item);

/** Device pixels a bounds covers, rounded outward and cut to the viewport; the whole viewport for
 * a value that is not a number, empty for nothing. */
PixelRect to_pixels(const Bounds& bounds, PixelSize viewport);

}  // namespace scx::tree
