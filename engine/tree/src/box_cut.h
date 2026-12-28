#pragma once

#include "scx/core/geometry.h"
#include "scx/gpu/instance.h"
#include "scx/tree/transform.h"

namespace scx::tree {

/**
 * The edges of a box in device pixels, in 64-bit floats. A float near 300,000 has steps of 1/32
 * pixel, so a box that long loses the place of an edge that is on the screen when its far edge is
 * a float sum, and again when the shader measures from its center.
 */
struct Edges {
  double left = 0;
  double top = 0;
  double right = 0;
  double bottom = 0;
};

/** The edges of a node's box: child_frame and frame_rect in 64-bit floats. A mirrored or scaled box
 * is placed from a point that can itself be far off the window. */
Edges edges_of(const Frame& parent, const Node& node, const NodeTransform& own, float scale);

/** Whether a box (device pixels) goes so far off the window that cut_box may cut it. */
bool goes_far(const Rect& rect, PixelSize viewport);

/**
 * The box to draw for `exact`: on an axis where it goes far, the part away from the window is cut
 * off, so the numbers left are small and the edges on the screen are in their place. `reach` is how
 * far from an edge its effects go (the largest radius, the border, a shadow's fade); no cut is near
 * enough to show one of them. The cut follows the viewport: a frame of another size is repainted
 * whole anyway.
 */
Rect cut_box(const Edges& exact, float reach, PixelSize viewport);

/** The gradient of a box moved to the part of it that `cut_box` kept: every pixel keeps its color.
 */
gpu::Float4 cut_gradient(const gpu::Float4& gradient, const Edges& exact, const Rect& cut);

}  // namespace scx::tree
