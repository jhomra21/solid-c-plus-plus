#include "scx/tree/paint.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace scx::tree {

namespace {

/** Pixels of slack around every test, for glyph rounding and the filtering at a quad's edge. */
constexpr float kCullSlack = 2.0F;

/** What a node's own drawing came to. */
enum class Emission : std::uint8_t { kNone, kDrawn, kCulled };

/** A device-pixel box. */
struct Span {
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
};

/** Where a text element's line starts: the pen origin and the baseline, in device pixels. */
struct TextOrigin {
  float x = 0;
  float baseline = 0;
};

class Painter {
 public:
  Painter(const Tree* tree, const LiveSlots* live, text::FontEngine* font, float scale,
          PixelSize viewport, bool cull, gpu::Scene* scene)
      : tree_(tree),
        live_(live),
        font_(font),
        scale_(scale),
        viewport_(viewport),
        cull_(cull),
        scene_(scene) {}

  void paint_node(std::uint32_t index, float parent_x, float parent_y) {
    const Node& node = *tree_->node(index);

    const Rect box{
        .x = parent_x + node.rect.x + value(node, PropId::kTranslateX),
        .y = parent_y + node.rect.y + value(node, PropId::kTranslateY),
        .width = node.rect.width,
        .height = node.rect.height,
    };

    ++stats_.visited;
    const bool is_text = node.type == ElementType::kText;
    Emission own = node.props.has(PropId::kFill) ? paint_fill(node, box) : Emission::kNone;

    if (is_text) own = merge(own, paint_text(node, box));
    tally(own);

    if (is_text) return;

    if (!cull_) {
      for (const std::uint32_t child : node.children) paint_node(child, box.x, box.y);

      return;
    }

    // The kids hold each child's reach in one array, so a list of 10,000 rows is tested without
    // loading 10,000 nodes.
    for (const KidReach& kid : bounds_of(index).kids) {
      if (!kid.walk && kid_outside(kid, box)) continue;
      paint_node(kid.index, box.x, box.y);
    }
  }

  const PaintStats& stats() const { return stats_; }

  void reset_stats() { stats_ = {}; }

 private:
  static Emission merge(Emission first, Emission second) {
    if (first == Emission::kDrawn || second == Emission::kDrawn) return Emission::kDrawn;

    return first == Emission::kCulled || second == Emission::kCulled ? Emission::kCulled
                                                                     : Emission::kNone;
  }

  void tally(Emission own) {
    if (own == Emission::kDrawn) ++stats_.emitted;

    if (own == Emission::kCulled) ++stats_.culled;
  }

  /** A prop's number: the live slot it is bound to when there is one, else the prop itself. */
  float value(const Node& node, PropId prop) const {
    for (const LiveBinding& binding : node.bindings) {
      if (binding.prop == prop) return (live_->get(binding.slot) * binding.scale) + binding.offset;
    }

    return node.props.f32(prop);
  }

  /** Whether the node's own translate is bound to a live slot. */
  static bool live_translated(const Node& node) {
    return std::ranges::any_of(node.bindings, [](const LiveBinding& binding) {
      return binding.prop == PropId::kTranslateX || binding.prop == PropId::kTranslateY;
    });
  }

  /**
   * The reach of a text line from its box, in device pixels. The ink goes past the box by the
   * face's glyph bounds, and a line can be wider than its box (a narrow column, a shrunk flex
   * item), so the right edge uses the longer of the box and the most advance N bytes can add up to.
   */
  Span text_reach(const Node& node, const Rect& box, const text::FontMetrics& face,
                  const TextOrigin& origin) const {
    const float reach =
        std::max(box.width * scale_, static_cast<float>(text_bytes(node)) * face.max_advance);

    return {
        .left = origin.x - face.ink_left - kCullSlack,
        .top = origin.baseline - face.ink_up - kCullSlack,
        .right = origin.x + reach + face.ink_right + kCullSlack,
        .bottom = origin.baseline + face.ink_down + kCullSlack,
    };
  }

  static void unite(SubtreeBounds& into, const Span& span) {
    if (into.empty) {
      into.left = span.left;
      into.top = span.top;
      into.right = span.right;
      into.bottom = span.bottom;
      into.empty = false;

      return;
    }

    into.left = std::min(into.left, span.left);
    into.top = std::min(into.top, span.top);
    into.right = std::max(into.right, span.right);
    into.bottom = std::max(into.bottom, span.bottom);
  }

  /**
   * The cached reach of a node's subtree at this scale, made now when a change cleared it. It is
   * made children first, so a node whose bounds are set has every descendant's set too.
   */
  const SubtreeBounds& bounds_of(std::uint32_t index) {
    const Node& node = *tree_->node(index);
    SubtreeBounds& made = node.bounds;

    if (made.scale == scale_) return made;
    made = {.scale = scale_, .nodes = 1};
    const Rect local{.x = 0, .y = 0, .width = node.rect.width, .height = node.rect.height};
    const bool has_fill = node.props.has(PropId::kFill);

    if (has_fill) {
      unite(made,
            {.left = 0, .top = 0, .right = local.width * scale_, .bottom = local.height * scale_});
      made.drawing = 1;
    }

    if (node.type == ElementType::kText) {
      const auto weight = static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight));

      const text::FontMetrics face =
          font_->metrics(node.props.f32(PropId::kFontSize) * scale_, weight);

      unite(made, text_reach(node, local, face, text_origin(node, local, face)));
      made.drawing = 1;

      return made;
    }

    made.kids.reserve(node.children.size());

    for (const std::uint32_t child : node.children) {
      const Node& below = *tree_->node(child);

      if (live_translated(below)) {
        made.live_below = true;
        made.kids.push_back({.index = child, .walk = true});
        continue;
      }

      const SubtreeBounds& reach = bounds_of(child);
      const float shift_x = (below.rect.x + below.props.f32(PropId::kTranslateX)) * scale_;
      const float shift_y = (below.rect.y + below.props.f32(PropId::kTranslateY)) * scale_;

      made.live_below = made.live_below || reach.live_below;
      made.nodes += reach.nodes;
      made.drawing += reach.drawing;
      made.kids.push_back({
          .index = child,
          .left = reach.left + shift_x,
          .top = reach.top + shift_y,
          .right = reach.right + shift_x,
          .bottom = reach.bottom + shift_y,
          .nodes = reach.nodes,
          .drawing = reach.drawing,
          .walk = reach.live_below,
          .empty = reach.empty,
      });

      const KidReach& kid = made.kids.back();

      if (!kid.empty)
        unite(made, {.left = kid.left, .top = kid.top, .right = kid.right, .bottom = kid.bottom});
    }

    return made;
  }

  /**
   * Skips a child's whole subtree when nothing it can draw is on the window; parent is the
   * parent's absolute box. A child with a live-translated descendant is walked instead (its
   * place is not in the bounds), and its own children then get this same test.
   */
  bool kid_outside(const KidReach& kid, const Rect& parent) {
    const float x = parent.x * scale_;
    const float y = parent.y * scale_;

    if (!kid.empty && !outside({
                          .left = x + kid.left - kCullSlack,
                          .top = y + kid.top - kCullSlack,
                          .right = x + kid.right + kCullSlack,
                          .bottom = y + kid.bottom + kCullSlack,
                      })) {
      return false;
    }

    ++stats_.skipped;
    stats_.skipped_nodes += kid.nodes;
    stats_.culled += kid.drawing;

    return true;
  }
  /** True when nothing of `span` is on the window. */
  bool outside(const Span& span) const {
    return cull_ && (span.right <= 0 || span.bottom <= 0 ||
                     span.left >= static_cast<float>(viewport_.width) ||
                     span.top >= static_cast<float>(viewport_.height));
  }

  Emission paint_fill(const Node& node, const Rect& box) {
    const Rect device = scaled(box);

    if (outside({
            .left = device.x,
            .top = device.y,
            .right = device.x + device.width,
            .bottom = device.y + device.height,
        })) {
      return Emission::kCulled;
    }

    const Color color = unpack_rgba8(node.props.u32(PropId::kFill));
    const float level = std::clamp(value(node, PropId::kFillLevel), 0.0F, 1.0F);

    if (color.a <= 0.0F || level <= 0.0F) return Emission::kNone;

    // The fill covers the bottom part of the box that fill_level says: a meter's bar.
    const Rect shown{
        .x = box.x,
        .y = box.y + (box.height * (1.0F - level)),
        .width = box.width,
        .height = box.height * level,
    };

    scene_->rects.push_back({
        .rect = scaled(shown),
        .radius = node.props.f32(PropId::kRadius) * scale_,
        .color = color,
    });
    extend_run(gpu::DrawKind::kRects);

    return Emission::kDrawn;
  }

  /**
   * The pen origin and baseline of a text element. The glyph bitmaps carry no sub-pixel offset, so
   * the pen starts on a whole pixel, and the line's extra height (line_height above the font's
   * own) is split above and below the glyphs. Culling and drawing both use this.
   */
  TextOrigin text_origin(const Node& node, const Rect& box, const text::FontMetrics& face) const {
    const float natural = face.ascent + face.descent;

    const float line = node.props.has(PropId::kLineHeight)
                           ? node.props.f32(PropId::kLineHeight) * scale_
                           : natural;

    return {
        .x = std::round(box.x * scale_),
        .baseline = std::round((box.y * scale_) + ((line - natural) / 2) + face.ascent),
    };
  }

  /** The most characters a line of this element can have: its text nodes' bytes. */
  std::size_t text_bytes(const Node& node) const {
    std::size_t bytes = 0;

    for (const std::uint32_t child : node.children) bytes += tree_->node(child)->text.size();

    return bytes;
  }

  /**
   * Whether the line of this element can touch the window, from the face alone. The ink reaches
   * past the box by the face's glyph bounds, and a line can be wider than its box (a narrow
   * column, a shrunk flex item), so the right edge uses the longer of the box and the most
   * advance N bytes can add up to.
   */
  bool text_outside(const Node& node, const Rect& box, const text::FontMetrics& face,
                    const TextOrigin& origin) const {
    return outside(text_reach(node, box, face, origin));
  }

  Emission paint_text(const Node& node, const Rect& box) {
    const auto weight = static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight));
    const float pixel_size = node.props.f32(PropId::kFontSize) * scale_;
    const text::FontMetrics face = font_->metrics(pixel_size, weight);
    const TextOrigin origin = text_origin(node, box, face);

    if (text_outside(node, box, face, origin)) return Emission::kCulled;
    const text::TextLayout* shaped = font_->cached(node.text_ref, pixel_size);

    if (shaped == nullptr) {
      const auto made =
          font_->shape(text_content(*tree_, node), pixel_size, weight, &node.text_ref);

      if (!made) return Emission::kDrawn;
      shaped = *made;
    }

    emit_glyphs(node, origin, *shaped);

    return Emission::kDrawn;
  }

  void emit_glyphs(const Node& node, const TextOrigin& origin, const text::TextLayout& shaped) {
    const Color color = unpack_rgba8(node.props.u32(PropId::kTextColor));

    for (const text::GlyphQuad& glyph : shaped.glyphs) {
      Rect rect = glyph.rect;

      rect.x += origin.x;
      rect.y += origin.baseline;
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
  const LiveSlots* live_;
  text::FontEngine* font_;
  float scale_;
  PixelSize viewport_;
  bool cull_;
  gpu::Scene* scene_;
  PaintStats stats_;
};

}  // namespace

gpu::Scene paint(const Tree& tree, const LiveSlots& live, text::FontEngine& font,
                 PixelSize viewport, float scale, const Color& clear, const PaintOptions& options) {
  font.begin_frame(scale);
  gpu::Scene scene{.viewport = viewport, .clear = clear};
  Painter painter(&tree, &live, &font, scale, viewport, options.cull, &scene);

  painter.paint_node(Tree::root_index(), 0, 0);

  // A full atlas was emptied while painting: glyph rectangles already in the scene point at
  // pixels that are gone, so the frame is made again against the fresh atlas.
  if (font.atlas_reset_since_frame()) {
    font.begin_retry();
    scene = gpu::Scene{.viewport = viewport, .clear = clear};
    painter.reset_stats();
    painter.paint_node(Tree::root_index(), 0, 0);
  }

  if (options.stats != nullptr) {
    *options.stats = painter.stats();
    options.stats->rects = static_cast<std::uint32_t>(scene.rects.size());
    options.stats->glyphs = static_cast<std::uint32_t>(scene.glyphs.size());
  }

  return scene;
}

}  // namespace scx::tree
