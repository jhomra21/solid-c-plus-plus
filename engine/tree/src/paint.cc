#include "scx/tree/paint.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <numbers>

namespace scx::tree {

namespace {

/** Pixels of slack around every test, for glyph rounding and the filtering at a quad's edge. */
constexpr float kCullSlack = 2.0F;

/** What a node's own drawing came to. */
enum class Emission : std::uint8_t { kNone, kDrawn, kCulled };

/** Shadow blur is at most this many device pixels of sigma, whatever the scale. */
constexpr float kMaxShadowSigma = 500.0F;

/** The gaussian is below 0.2 percent at three sigma, and the quad grows by that much. */
constexpr float kShadowSigmas = 3.0F;

constexpr float kDegreesToRadians = std::numbers::pi_v<float> / 180.0F;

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

  void paint_node(std::uint32_t index, float parent_x, float parent_y, float parent_opacity) {
    const Node& node = *tree_->node(index);

    // Opacity multiplies into descendants (D-57): a child of a half-opaque parent draws at half of
    // its own. Clamped here as well as by the decoder, for a scene that did not come from it.
    const float opacity = parent_opacity * std::clamp(std::isfinite(value(node, PropId::kOpacity))
                                                          ? value(node, PropId::kOpacity)
                                                          : 1.0F,
                                                      0.0F, 1.0F);

    const Rect box{
        .x = parent_x + node.rect.x + value(node, PropId::kTranslateX),
        .y = parent_y + node.rect.y + value(node, PropId::kTranslateY),
        .width = node.rect.width,
        .height = node.rect.height,
    };

    ++stats_.visited;

    if (opacity <= 0.0F) return;
    const bool is_text = node.type == ElementType::kText;
    Emission own = paint_box(node, box, opacity);

    if (is_text) own = merge(own, paint_text(node, box, opacity));
    tally(own);

    if (is_text) return;

    if (!cull_) {
      for (const std::uint32_t child : node.children) paint_node(child, box.x, box.y, opacity);

      return;
    }

    // The kids hold each child's reach in one array, so a list of 10,000 rows is tested without
    // loading 10,000 nodes.
    for (const KidReach& kid : bounds_of(index).kids) {
      if (!kid.walk && kid_outside(kid, box)) continue;
      paint_node(kid.index, box.x, box.y, opacity);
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

    if (has_box_paint(node)) {
      unite(made, own_reach(node, local));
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

  /** A fill, a visible border or a visible shadow: anything a box draws. */
  static bool has_box_paint(const Node& node) {
    return node.props.has(PropId::kFill) || border_visible(node) || shadow_visible(node);
  }

  static bool border_visible(const Node& node) {
    return node.props.f32(PropId::kBorderWidth) > 0.0F && node.props.has(PropId::kBorderColor) &&
           alpha_of(node.props.u32(PropId::kBorderColor)) != 0;
  }

  static bool shadow_visible(const Node& node) {
    return node.props.has(PropId::kShadowColor) &&
           alpha_of(node.props.u32(PropId::kShadowColor)) != 0;
  }

  static std::uint32_t alpha_of(std::uint32_t packed) { return packed & 0xFFU; }

  static gpu::Rgba8 rgba8_of(std::uint32_t packed) {
    return {
        .r = static_cast<std::uint8_t>(packed >> 24U),
        .g = static_cast<std::uint8_t>(packed >> 16U),
        .b = static_cast<std::uint8_t>(packed >> 8U),
        .a = static_cast<std::uint8_t>(packed),
    };
  }

  /** The shadow's blur as a Gaussian sigma in device pixels (the CSS blur radius is twice it). */
  float shadow_sigma(const Node& node) const {
    return std::min(node.props.f32(PropId::kShadowBlur) * scale_ * 0.5F, kMaxShadowSigma);
  }

  /** Where the node's own box and shadow reach, in device pixels from the box origin. */
  Span own_reach(const Node& node, const Rect& local) const {
    Span reach{.left = 0, .top = 0, .right = local.width * scale_, .bottom = local.height * scale_};

    if (!shadow_visible(node)) return reach;

    const float grow = (node.props.f32(PropId::kShadowSpread) * scale_) +
                       (kShadowSigmas * shadow_sigma(node)) + kCullSlack;

    const float x = node.props.f32(PropId::kShadowX) * scale_;
    const float y = node.props.f32(PropId::kShadowY) * scale_;

    reach.left = std::min(reach.left, x - grow);
    reach.top = std::min(reach.top, y - grow);
    reach.right = std::max(reach.right, reach.right + x + grow);
    reach.bottom = std::max(reach.bottom, reach.bottom + y + grow);

    return reach;
  }

  /**
   * The four corner radii in device pixels: the corner's own prop when set, else radius. Scaled
   * down together, as CSS does, by the smallest factor that makes every pair of neighbours fit its
   * side, so two big radii never overlap.
   */
  gpu::Float4 corner_radii(const Node& node, const Rect& device) const {
    const float base = node.props.f32(PropId::kRadius) * scale_;

    const auto pick = [&](PropId corner) {
      return std::max(0.0F, node.props.has(corner) ? node.props.f32(corner) * scale_ : base);
    };

    const gpu::Float4 radii{
        .x = pick(PropId::kRadiusTopLeft),
        .y = pick(PropId::kRadiusTopRight),
        .z = pick(PropId::kRadiusBottomRight),
        .w = pick(PropId::kRadiusBottomLeft),
    };

    float factor = 1.0F;

    const auto fit = [&factor](float side, float first, float second) {
      if (first + second > side) factor = std::min(factor, side / (first + second));
    };

    fit(device.width, radii.x, radii.y);
    fit(device.width, radii.w, radii.z);
    fit(device.height, radii.x, radii.w);
    fit(device.height, radii.y, radii.z);

    return {
        .x = radii.x * factor,
        .y = radii.y * factor,
        .z = radii.z * factor,
        .w = radii.w * factor,
    };
  }

  /** The gradient direction for an angle in degrees (0 up, 90 right, 180 down), as a unit vector.
   */
  static gpu::Float4 gradient_of(const Node& node) {
    constexpr float kExact = 1.0E-7F;

    const double angle = static_cast<double>(node.props.f32(PropId::kGradientAngle)) *
                         static_cast<double>(kDegreesToRadians);

    const auto clean = [](double component) {
      const auto narrowed = static_cast<float>(component);

      return std::abs(narrowed) < kExact ? 0.0F : narrowed;
    };

    const float from = std::clamp(node.props.f32(PropId::kGradientFromStop), 0.0F, 1.0F);
    const float to = std::clamp(node.props.f32(PropId::kGradientToStop), from, 1.0F);

    return {.x = clean(std::sin(angle)), .y = clean(-std::cos(angle)), .z = from, .w = to};
  }

  /** Draws the node's shadow, then its box: a fill (or gradient) with a border, in one instance. */
  Emission paint_box(const Node& node, const Rect& box, float opacity) {
    if (!has_box_paint(node)) return Emission::kNone;
    const Rect device = scaled(box);

    if (outside(translated(own_reach(node, device_local(box)), device))) return Emission::kCulled;
    const float level = std::clamp(value(node, PropId::kFillLevel), 0.0F, 1.0F);

    // The box covers the bottom part of its height that fill_level says: a meter's bar.
    const Rect shown{
        .x = box.x,
        .y = box.y + (box.height * (1.0F - level)),
        .width = box.width,
        .height = box.height * level,
    };

    const Rect shown_device = scaled(shown);

    // A box with no area draws nothing: a zero-size quad has no distance field to evaluate.
    if (!(shown_device.width > 0.0F) || !(shown_device.height > 0.0F)) return Emission::kNone;
    const gpu::Float4 radii = corner_radii(node, shown_device);
    bool drew = false;

    if (shadow_visible(node)) drew = emit_shadow(node, shown_device, radii, opacity);

    if (node.props.has(PropId::kFill) || border_visible(node)) {
      emit_box(node, shown_device, radii, opacity);
      drew = true;
    }

    return drew ? Emission::kDrawn : Emission::kNone;
  }

  /** The node's rectangle at the origin, in logical points: its size and nothing else. */
  static Rect device_local(const Rect& box) {
    return {.x = 0, .y = 0, .width = box.width, .height = box.height};
  }

  /** A reach measured from a box origin, moved to the box's place in the window. */
  static Span translated(const Span& reach, const Rect& device) {
    return {
        .left = device.x + reach.left,
        .top = device.y + reach.top,
        .right = device.x + reach.right,
        .bottom = device.y + reach.bottom,
    };
  }

  void emit_box(const Node& node, const Rect& rect, const gpu::Float4& radii, float opacity) {
    const bool gradient = node.props.has(PropId::kFill) && node.props.has(PropId::kGradientTo);

    const float border =
        border_visible(node) ? node.props.f32(PropId::kBorderWidth) * scale_ : 0.0F;

    gpu::PaintInstance instance{
        .rect = rect,
        .radii = radii,
        .fill =
            node.props.has(PropId::kFill) ? rgba8_of(node.props.u32(PropId::kFill)) : gpu::Rgba8{},
        .border_color = rgba8_of(node.props.u32(PropId::kBorderColor)),
        .border_width = border,
        .opacity = opacity,
    };

    if (gradient) {
      instance.gradient = gradient_of(node);
      instance.fill_to = rgba8_of(node.props.u32(PropId::kGradientTo));
      instance.flags |= gpu::kFlagGradient;
    }

    scene_->rects.push_back(instance);
    extend_run(gpu::DrawKind::kRects);
  }

  /**
   * The shadow is one instance drawn before its box: the box shifted by the offset and grown by the
   * spread (a radius grows with it, but a square corner stays square), blurred in the shader. A
   * shadow with no area is not drawn.
   */
  bool emit_shadow(const Node& node, const Rect& rect, const gpu::Float4& radii, float opacity) {
    const float spread = node.props.f32(PropId::kShadowSpread) * scale_;

    const Rect grown{
        .x = rect.x + (node.props.f32(PropId::kShadowX) * scale_) - spread,
        .y = rect.y + (node.props.f32(PropId::kShadowY) * scale_) - spread,
        .width = rect.width + (2.0F * spread),
        .height = rect.height + (2.0F * spread),
    };

    if (!(grown.width > 0.0F) || !(grown.height > 0.0F)) return false;

    const auto spread_radius = [spread](float radius) {
      return radius > 0.0F ? std::max(radius + spread, 0.0F) : 0.0F;
    };

    scene_->rects.push_back({
        .rect = grown,
        .radii =
            {
                .x = spread_radius(radii.x),
                .y = spread_radius(radii.y),
                .z = spread_radius(radii.z),
                .w = spread_radius(radii.w),
            },
        .fill = rgba8_of(node.props.u32(PropId::kShadowColor)),
        .opacity = opacity,
        .blur = shadow_sigma(node),
        .flags = gpu::kFlagShadow,
    });
    extend_run(gpu::DrawKind::kRects);

    return true;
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

  Emission paint_text(const Node& node, const Rect& box, float opacity) {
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

    emit_glyphs(node, origin, *shaped, opacity);

    return Emission::kDrawn;
  }

  void emit_glyphs(const Node& node, const TextOrigin& origin, const text::TextLayout& shaped,
                   float opacity) {
    const gpu::Rgba8 color = rgba8_of(node.props.u32(PropId::kTextColor));

    for (const text::GlyphQuad& glyph : shaped.glyphs) {
      Rect rect = glyph.rect;

      rect.x += origin.x;
      rect.y += origin.baseline;
      scene_->glyphs.push_back({.rect = rect, .uv = glyph.uv, .color = color, .opacity = opacity});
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

  painter.paint_node(Tree::root_index(), 0, 0, 1.0F);

  // A full atlas was emptied while painting: glyph rectangles already in the scene point at
  // pixels that are gone, so the frame is made again against the fresh atlas.
  if (font.atlas_reset_since_frame()) {
    font.begin_retry();
    scene = gpu::Scene{.viewport = viewport, .clear = clear};
    painter.reset_stats();
    painter.paint_node(Tree::root_index(), 0, 0, 1.0F);
  }

  if (options.stats != nullptr) {
    *options.stats = painter.stats();
    options.stats->rects = static_cast<std::uint32_t>(scene.rects.size());
    options.stats->glyphs = static_cast<std::uint32_t>(scene.glyphs.size());
  }

  return scene;
}

}  // namespace scx::tree
