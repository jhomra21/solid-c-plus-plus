#include "box_cut.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace scx::tree {

namespace {

/** Pixels off the window a box may go and be drawn as it is. Up to here the numbers are small
 * enough, and an ordinary box is never touched. */
constexpr double kFar = 4096;

/** Pixels off the window a cut is at least. */
constexpr double kMargin = 256;

struct Stretch {
  float start = 0;
  float extent = 0;
};

bool far_off(double near, double far, std::uint32_t side) {
  return near < -kFar || far > static_cast<double>(side) + kFar;
}

Stretch stretch(double first, double last) {
  const auto start = static_cast<float>(first);

  return {.start = start, .extent = static_cast<float>(last - static_cast<double>(start))};
}

Stretch cut_axis(double near, double far, double reach, std::uint32_t side) {
  if (!far_off(near, far, side)) return stretch(near, far);

  // Three reaches: one for the effects at the cut, and two that must fit between the cut and an
  // edge that is itself up to one reach off the window, so the shader's clamps do not change.
  const double margin = std::max(kMargin, std::ceil(3 * reach));
  const double first = std::max(near, -margin);
  const double last = std::min(far, static_cast<double>(side) + margin);

  // Nothing of the box is near the window.
  if (last <= first || last - first < 2 * reach) return stretch(near, far);

  return stretch(first, last);
}

/** One axis of child_frame, then frame_rect. */
struct Axis {
  double offset = 0;
  double factor = 1;
  double position = 0;
  double extent = 0;
  double translate = 0;
  double scale = 1;
  double origin = 0;
};

struct Ends {
  double near = 0;
  double far = 0;
};

Ends ends_of(const Axis& axis, double unit) {
  const double grow = (1 - axis.scale) * axis.origin * axis.extent;
  const double first = axis.offset + (axis.factor * (axis.position + axis.translate + grow));
  const double second = first + (axis.factor * axis.scale * axis.extent);

  return {.near = std::min(first, second) * unit, .far = std::max(first, second) * unit};
}

}  // namespace

Edges edges_of(const Frame& parent, const Node& node, const NodeTransform& own, float scale) {
  const Ends across = ends_of({.offset = parent.tx,
                               .factor = parent.sx,
                               .position = node.rect.x,
                               .extent = node.rect.width,
                               .translate = own.translate_x,
                               .scale = own.scale_x,
                               .origin = own.origin_x},
                              scale);

  const Ends down = ends_of({.offset = parent.ty,
                             .factor = parent.sy,
                             .position = node.rect.y,
                             .extent = node.rect.height,
                             .translate = own.translate_y,
                             .scale = own.scale_y,
                             .origin = own.origin_y},
                            scale);

  return {.left = across.near, .top = down.near, .right = across.far, .bottom = down.far};
}

bool goes_far(const Rect& rect, PixelSize viewport) {
  return far_off(rect.x, rect.x + rect.width, viewport.width) ||
         far_off(rect.y, rect.y + rect.height, viewport.height);
}

Rect cut_box(const Edges& exact, float reach, PixelSize viewport) {
  const Stretch across = cut_axis(exact.left, exact.right, reach, viewport.width);
  const Stretch down = cut_axis(exact.top, exact.bottom, reach, viewport.height);

  return {.x = across.start, .y = down.start, .width = across.extent, .height = down.extent};
}

gpu::Float4 cut_gradient(const gpu::Float4& gradient, const Edges& exact, const Rect& cut) {
  const double x = gradient.x;
  const double y = gradient.y;

  // As the shader does: the line through the box's center, as long as the box is along it.
  const double whole =
      (std::abs(x) * (exact.right - exact.left)) + (std::abs(y) * (exact.bottom - exact.top));

  const double kept = (std::abs(x) * cut.width) + (std::abs(y) * cut.height);

  if (!(kept > 0) || !std::isfinite(whole)) return gradient;
  const double center_x = (exact.left + exact.right) / 2;
  const double center_y = (exact.top + exact.bottom) / 2;

  const double shift = (x * (cut.x + (static_cast<double>(cut.width) / 2) - center_x)) +
                       (y * (cut.y + (static_cast<double>(cut.height) / 2) - center_y));

  const auto moved = [&](float stop) {
    return static_cast<float>(0.5 + (((whole * (stop - 0.5)) - shift) / kept));
  };

  return {.x = gradient.x, .y = gradient.y, .z = moved(gradient.z), .w = moved(gradient.w)};
}

}  // namespace scx::tree
