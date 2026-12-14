#include "draw_items.h"

#include <algorithm>
#include <cmath>

#include "scx/core/nth.h"

namespace scx::tree {

void draw_order(const gpu::Scene& scene, Order& out) {
  out.clear();

  if (scene.runs.empty()) {
    for (std::uint32_t at = 0; at < scene.rects.size(); ++at) out.push_back({.index = at});

    for (std::uint32_t at = 0; at < scene.glyphs.size(); ++at) {
      out.push_back({.index = at, .glyph = true});
    }

    return;
  }

  for (const gpu::DrawRun& run : scene.runs) {
    for (std::uint32_t at = 0; at < run.count; ++at) {
      out.push_back({.index = run.first + at, .glyph = run.kind == gpu::DrawKind::kGlyphs});
    }
  }
}

bool same_item(const gpu::Scene& a, DrawRef x, const gpu::Scene& b, DrawRef y) {
  if (x.glyph != y.glyph) return false;

  if (x.glyph) return same_bytes(nth(a.glyphs, x.index), nth(b.glyphs, y.index));

  return same_bytes(nth(a.rects, x.index), nth(b.rects, y.index));
}

void add_item(Bounds& into, const gpu::Scene& scene, DrawRef item) {
  if (item.glyph) {
    add_instance(into, nth(scene.glyphs, item.index));
  } else {
    add_instance(into, nth(scene.rects, item.index));
  }
}

PixelRect to_pixels(const Bounds& bounds, PixelSize viewport) {
  if (!bounds.valid) return whole(viewport);

  if (bounds.empty) return {};
  const auto limit_x = static_cast<float>(viewport.width);
  const auto limit_y = static_cast<float>(viewport.height);
  const float left = std::clamp(std::floor(bounds.left), 0.0F, limit_x);
  const float top = std::clamp(std::floor(bounds.top), 0.0F, limit_y);
  const float right = std::clamp(std::ceil(bounds.right), 0.0F, limit_x);
  const float bottom = std::clamp(std::ceil(bounds.bottom), 0.0F, limit_y);

  if (right <= left || bottom <= top) return {};

  return {
      .x = static_cast<std::int32_t>(left),
      .y = static_cast<std::int32_t>(top),
      .width = static_cast<std::int32_t>(right - left),
      .height = static_cast<std::int32_t>(bottom - top),
  };
}

}  // namespace scx::tree
