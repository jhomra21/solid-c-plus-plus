#include "bounds.h"

#include <algorithm>
#include <cmath>

namespace scx::tree {

namespace {

/** Pixels an instance's quad reaches past its box for the antialiased edge. */
constexpr float kEdge = 1.0F;

/** How many sigma a shadow's quad reaches (shaders.cc: 1 + 3 sigma). */
constexpr float kShadowSigmas = 3.0F;

/** A box, grown by `grow` on every side and cut to its clip when the instance has one. */
void add_box(Bounds& into, const Rect& box, float grow, bool clipped, const Rect& clip) {
  float left = std::min(box.x, box.x + box.width) - grow;
  float top = std::min(box.y, box.y + box.height) - grow;
  float right = std::max(box.x, box.x + box.width) + grow;
  float bottom = std::max(box.y, box.y + box.height) + grow;

  if (clipped) {
    left = std::max(left, clip.x - kEdge);
    top = std::max(top, clip.y - kEdge);
    right = std::min(right, clip.x + clip.width + kEdge);
    bottom = std::min(bottom, clip.y + clip.height + kEdge);
  }

  into.add(left, top, right, bottom);
}

}  // namespace

void Bounds::add(float l, float t, float r, float b) {
  if (!(std::isfinite(l) && std::isfinite(t) && std::isfinite(r) && std::isfinite(b))) {
    valid = false;

    return;
  }

  if (r <= l || b <= t) return;

  if (empty) {
    *this = {.left = l, .top = t, .right = r, .bottom = b, .valid = valid, .empty = false};

    return;
  }

  left = std::min(left, l);
  top = std::min(top, t);
  right = std::max(right, r);
  bottom = std::max(bottom, b);
}

void add_instance(Bounds& into, const gpu::PaintInstance& instance) {
  const bool shadow = (instance.flags & gpu::kFlagShadow) != 0;
  const float reach = shadow ? kEdge + (kShadowSigmas * std::max(instance.blur, 0.0F)) : kEdge;

  add_box(into, instance.rect, reach, (instance.flags & gpu::kFlagClip) != 0, instance.clip);
}

void add_instance(Bounds& into, const gpu::GlyphInstance& instance) {
  add_box(into, instance.rect, kEdge, (instance.flags & gpu::kFlagClip) != 0, instance.clip);
}

}  // namespace scx::tree
