#include "scx/tree/paint.h"

#include <cmath>
#include <string>

namespace scx::tree {

namespace {

class Painter {
 public:
  Painter(const Tree* tree, text::FontEngine* font, float scale, gpu::Scene* scene)
      : tree_(tree), font_(font), scale_(scale), scene_(scene) {}

  void paint_node(std::uint32_t index, float parent_x, float parent_y) {
    const Node& node = *tree_->node(index);

    const Rect box{
        .x = parent_x + node.rect.x,
        .y = parent_y + node.rect.y,
        .width = node.rect.width,
        .height = node.rect.height,
    };

    if (node.props.has(PropId::kFill)) paint_fill(node, box);

    if (node.type == ElementType::kText) {
      paint_text(node, box);

      return;
    }

    for (const std::uint32_t child : node.children) paint_node(child, box.x, box.y);
  }

 private:
  void paint_fill(const Node& node, const Rect& box) {
    const Color color = unpack_rgba8(node.props.u32(PropId::kFill));

    if (color.a <= 0.0F) return;

    scene_->rects.push_back(
        {.rect = scaled(box), .radius = node.props.f32(PropId::kRadius) * scale_, .color = color});
    extend_run(gpu::DrawKind::kRects);
  }

  void paint_text(const Node& node, const Rect& box) {
    const std::string content = text_content(*tree_, node);
    const auto weight = static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight));
    auto shaped = font_->shape(content, node.props.f32(PropId::kFontSize) * scale_, weight);

    if (!shaped) return;
    const Color color = unpack_rgba8(node.props.u32(PropId::kTextColor));

    // The glyph bitmaps carry no sub-pixel offset, so the pen starts on a whole pixel, and the
    // line's extra height (line_height above the font's own) is split above and below the glyphs.
    const float natural = shaped->ascent + shaped->descent;

    const float line = node.props.has(PropId::kLineHeight)
                           ? node.props.f32(PropId::kLineHeight) * scale_
                           : natural;

    const float origin_x = std::round(box.x * scale_);
    const float baseline = std::round((box.y * scale_) + ((line - natural) / 2) + shaped->ascent);

    for (const text::GlyphQuad& glyph : shaped->glyphs) {
      Rect rect = glyph.rect;

      rect.x += origin_x;
      rect.y += baseline;
      scene_->glyphs.push_back({.rect = rect, .uv = glyph.uv, .color = color});
      extend_run(gpu::DrawKind::kGlyphs);
    }
  }

  Rect scaled(const Rect& box) const {
    return {
        .x = box.x * scale_,
        .y = box.y * scale_,
        .width = box.width * scale_,
        .height = box.height * scale_,
    };
  }

  void extend_run(gpu::DrawKind kind) {
    const auto position = static_cast<std::uint32_t>(
        (kind == gpu::DrawKind::kRects ? scene_->rects.size() : scene_->glyphs.size()) - 1);

    if (!scene_->runs.empty() && scene_->runs.back().kind == kind) {
      ++scene_->runs.back().count;

      return;
    }

    scene_->runs.push_back({.kind = kind, .first = position, .count = 1});
  }

  const Tree* tree_;
  text::FontEngine* font_;
  float scale_;
  gpu::Scene* scene_;
};

}  // namespace

gpu::Scene paint(const Tree& tree, text::FontEngine& font, PixelSize viewport, float scale,
                 const Color& clear) {
  gpu::Scene scene{.viewport = viewport, .clear = clear};
  Painter painter(&tree, &font, scale, &scene);

  painter.paint_node(Tree::root_index(), 0, 0);

  return scene;
}

}  // namespace scx::tree
