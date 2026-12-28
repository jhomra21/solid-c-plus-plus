#include "scx/tree/paint.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <numbers>
#include <optional>
#include <utility>
#include <vector>

#include "box_cut.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/transform.h"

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

/**
 * The clip in force: the intersection of the clipping ancestors' boxes in device pixels, and the
 * one corner radius the instance can carry. Nothing under an empty clip is drawn.
 */
struct Clip {
  bool active = false;
  bool empty = false;
  Span rect;
  /** The same intersection before any rounding. */
  Edges exact;
  float radius = 0;
  /** What the instances carry: rect, without the part of a very long clip far off the window. */
  Rect drawn;
};

/** Device pixels per logical point: for lengths that cannot stretch, and for each axis' offsets. */
struct Scaling {
  float unit = 1;
  float x = 1;
  float y = 1;
};

/** One node's place in the window. */
struct View {
  Frame frame;
  /** The transformed box in window logical points, positive size. */
  Rect box;
  Scaling scaling;
  bool flip_x = false;
  bool flip_y = false;
  /** The box's edges before any rounding, for a box that goes far off the window. */
  std::optional<Edges> exact;
};

/** The part of a box to draw: its device rectangle, and its exact edges when the box has them. */
struct Placed {
  Rect rect;
  std::optional<Edges> exact;
};

/** What the node's own drawing needs besides the node. */
struct Draw {
  View view;
  float opacity = 1;
  Clip clip;
};

Span span_of(const Rect& rect) {
  return {
      .left = rect.x,
      .top = rect.y,
      .right = rect.x + rect.width,
      .bottom = rect.y + rect.height,
  };
}

Edges widened(const Span& span) {
  return {.left = span.left, .top = span.top, .right = span.right, .bottom = span.bottom};
}

Rect rect_of(const Span& span) {
  return {
      .x = span.left,
      .y = span.top,
      .width = span.right - span.left,
      .height = span.bottom - span.top,
  };
}

template <typename Box>
Box intersect(const Box& first, const Box& second) {
  return {
      .left = std::max(first.left, second.left),
      .top = std::max(first.top, second.top),
      .right = std::min(first.right, second.right),
      .bottom = std::min(first.bottom, second.bottom),
  };
}

bool has_area(const Span& span) { return span.right > span.left && span.bottom > span.top; }

bool same(const Span& first, const Span& second) {
  return first.left == second.left && first.top == second.top && first.right == second.right &&
         first.bottom == second.bottom;
}

float largest(const gpu::Float4& radii) { return std::max({radii.x, radii.y, radii.z, radii.w}); }

/** The radius of an intersection: the clip that supplies its edges lends its corners. */
float intersection_radius(const Span& cut, const Span& mine, float my_radius, const Clip& outer) {
  const bool from_mine = same(cut, mine);
  const bool from_outer = same(cut, outer.rect);

  if (from_mine && from_outer) return std::max(my_radius, outer.radius);

  if (from_mine) return my_radius;

  return from_outer ? outer.radius : std::max(my_radius, outer.radius);
}

void apply_clip(gpu::PaintInstance& instance, const Clip& clip) {
  if (!clip.active) return;
  instance.clip = clip.drawn;
  instance.clip_radius = clip.radius;
  instance.flags |= gpu::kFlagClip;
}

void apply_clip(gpu::GlyphInstance& instance, const Clip& clip) {
  if (!clip.active) return;
  instance.clip = clip.drawn;
  instance.clip_radius = clip.radius;
  instance.flags |= gpu::kFlagClip;
}

class Painter {
 public:
  Painter(const Tree* tree, const LiveSlots* live, text::FontEngine* font, float scale,
          PixelSize viewport, bool cull, PaintFrame* frame)
      : tree_(tree),
        live_(live),
        font_(font),
        scale_(scale),
        viewport_(viewport),
        cull_(cull),
        scene_(&frame->order),
        spans_(&frame->spans),
        bound_(&frame->live) {}

  /** Paints the node and its subtree, and records where they landed (a culled subtree has none). */
  void paint_node(std::uint32_t index, const Frame& parent, float parent_opacity,
                  const Clip& clip) {
    NodeSpan& span = nth(*spans_, index);

    span = {
        .rect_first = static_cast<std::uint32_t>(scene_->rects.size()),
        .glyph_first = static_cast<std::uint32_t>(scene_->glyphs.size()),
        .run_first = scene_->runs.empty() ? 0 : static_cast<std::uint32_t>(scene_->runs.size() - 1),
    };

    span.rect_end = span.rect_first;
    span.glyph_end = span.glyph_first;
    paint_body(index, parent, parent_opacity, clip);
    span.rect_end = static_cast<std::uint32_t>(scene_->rects.size());
    span.glyph_end = static_cast<std::uint32_t>(scene_->glyphs.size());
  }

  const PaintStats& stats() const { return stats_; }

  void reset_stats() { stats_ = {}; }

 private:
  void paint_body(std::uint32_t index, const Frame& parent, float parent_opacity,
                  const Clip& clip) {
    const Node& node = *tree_->node(index);
    const float opacity = parent_opacity * own_opacity(node);
    const NodeTransform own = transform_of(node, *live_);

    ++stats_.visited;

    if (!node.bindings.empty()) bound_->push_back(index);

    // A scale of 0 flattens the node and everything under it to nothing: nothing is drawn, and
    // nothing here divides by it.
    if (opacity <= 0.0F || own.scale_x == 0.0F || own.scale_y == 0.0F) return;

    // A container with nothing of its own to draw has no use for the view's scaling and box.
    if (node.type != ElementType::kText && !node.clips && !has_box_paint(node)) {
      if (!clip.empty) {
        Frame inner = child_frame(parent, node, own);

        // A planted bug (tear T2): a view with nothing to draw moves what is inside it by a pixel.
        if (planted::active(planted::kWrapperShiftsChild)) inner.tx += 1.0F;
        walk_children(index, node, inner, opacity, clip);
      }

      return;
    }

    Draw draw{.view = view_of(node, parent, own), .opacity = opacity, .clip = clip};

    paint_own(index, node, draw);
  }

  /**
   * Opacity multiplies into descendants (D-57): a child of a half-opaque parent draws at half of
   * its own. Clamped here as well as by the decoder, for a scene that did not come from it.
   */
  float own_opacity(const Node& node) const {
    const float raw = value(node, PropId::kOpacity);

    // A planted bug (tear T2): an opacity of 0 is read as 1.
    if (planted::active(planted::kZeroOpacityPaints) && raw == 0.0F) return 1.0F;

    return std::clamp(std::isfinite(raw) ? raw : 1.0F, 0.0F, 1.0F);
  }

  /** A node that draws, clips or is text: its own drawing, then its children. */
  void paint_own(std::uint32_t index, const Node& node, Draw& draw) {
    const bool is_text = node.type == ElementType::kText;
    const Clip outer = draw.clip;
    Emission drawn = paint_box(node, draw);

    // The node's own fill, border and shadow are not cut by its own clip; its text and children
    // are.
    if (node.clips) draw.clip = narrowed(outer, node, draw.view);

    if (!draw.clip.empty && is_text) {
      Draw lettered = draw;

      // A planted bug (tear T2): a text is not cut by the clip it sits in.
      if (planted::active(planted::kClipIgnoredForText)) lettered.clip = Clip{};
      drawn = merge(drawn, paint_text(node, lettered));
    }

    NodeSpan& span = nth(*spans_, index);

    span.own = static_cast<std::uint32_t>(scene_->rects.size() - span.rect_first) +
               static_cast<std::uint32_t>(scene_->glyphs.size() - span.glyph_first);
    tally(drawn);

    if (!is_text && !draw.clip.empty) {
      walk_children(index, node, draw.view.frame, draw.opacity, draw.clip);
    }
  }

  static Emission merge(Emission first, Emission second) {
    if (first == Emission::kDrawn || second == Emission::kDrawn) return Emission::kDrawn;

    return first == Emission::kCulled || second == Emission::kCulled ? Emission::kCulled
                                                                     : Emission::kNone;
  }

  void tally(Emission own) {
    if (own == Emission::kDrawn) ++stats_.emitted;

    if (own == Emission::kCulled) ++stats_.culled;
  }

  void walk_children(std::uint32_t index, const Node& node, const Frame& frame, float opacity,
                     const Clip& clip) {
    if (!cull_) {
      bool later = false;

      for (const std::uint32_t child : node.children) {
        paint_node(child, frame, faded(opacity, later), clip);
        later = true;
      }

      return;
    }

    // The kids hold each child's reach in one array, so a list of 10,000 rows is tested without
    // loading 10,000 nodes. Most parents are unscaled and unclipped, which takes the cheap test.
    const std::vector<KidReach>& kids = bounds_of(index).kids;

    if (frame.sx == 1.0F && frame.sy == 1.0F && !clip.active) {
      walk_plain_kids(kids, frame, opacity, clip);

      return;
    }

    bool later = false;

    for (const KidReach& kid : kids) {
      if (!kid.walk && kid_outside(kid, frame, clip)) continue;
      paint_node(kid.index, frame, faded(opacity, later), clip);
      later = true;
    }
  }

  /** The kids of an unscaled, unclipped parent: four compares on the shifted reach, the same sums
   * as kid_outside's. */
  void walk_plain_kids(const std::vector<KidReach>& kids, const Frame& frame, float opacity,
                       const Clip& clip) {
    const float x = frame.tx * scale_;
    const float y = frame.ty * scale_;
    const auto width = static_cast<float>(viewport_.width);
    const auto height = static_cast<float>(viewport_.height);

    bool later = false;

    for (const KidReach& kid : kids) {
      if (!kid.walk &&
          (kid.empty || x + kid.right + kCullSlack <= 0.0F || y + kid.bottom + kCullSlack <= 0.0F ||
           x + kid.left - kCullSlack >= width || y + kid.top - kCullSlack >= height)) {
        skip(kid);

        continue;
      }

      paint_node(kid.index, frame, faded(opacity, later), clip);
      later = true;
    }
  }

  /** A planted bug (tear T2): every child after the first of its parent draws a tenth fainter. */
  static float faded(float opacity, bool later) {
    return later && planted::active(planted::kLaterSiblingsFade) ? opacity * 0.9F : opacity;
  }

  void skip(const KidReach& kid) {
    ++stats_.skipped;
    stats_.skipped_nodes += kid.nodes;
    stats_.culled += kid.drawing;
  }

  View view_of(const Node& node, const Frame& parent, const NodeTransform& own) const {
    View view;

    view.frame = child_frame(parent, node, own);

    // A planted bug (tear T2): a translate in y lands half a pixel off.
    if (planted::active(planted::kTranslateHalfPixel) && own.translate_y != 0.0F)
      view.frame.ty += 0.5F;
    view.box = frame_rect(view.frame, {.width = node.rect.width, .height = node.rect.height});

    // Lengths that cannot stretch on one axis take the smaller factor.
    view.scaling = {
        .unit = scale_ * std::min(std::abs(view.frame.sx), std::abs(view.frame.sy)),
        .x = scale_ * view.frame.sx,
        .y = scale_ * view.frame.sy,
    };
    view.flip_x = view.frame.sx < 0.0F;
    view.flip_y = view.frame.sy < 0.0F;

    if (goes_far(scaled(view.box), viewport_)) view.exact = edges_of(parent, node, own, scale_);

    return view;
  }

  /** The clip of a node with `clip` set, inside the clip already in force. */
  Clip narrowed(const Clip& outer, const Node& node, const View& view) const {
    const Rect device = scaled(view.box);
    const Span mine = span_of(device);
    const float radius = largest(corner_radii(node, device, view));
    const Span cut = outer.active ? intersect(mine, outer.rect) : mine;
    const Edges edges = view.exact.value_or(widened(mine));

    Clip clip{
        .active = true,
        .empty = !has_area(cut),
        .rect = cut,
        .exact = outer.active ? intersect(edges, outer.exact) : edges,
        .radius = outer.active ? intersection_radius(cut, mine, radius, outer) : radius,
        .drawn = rect_of(cut),
    };

    if (goes_far(clip.drawn, viewport_)) {
      clip.drawn = cut_box(clip.exact, clip.radius, viewport_);
    }

    return clip;
  }

  /** A prop's number: the live slot it is bound to when there is one, else the prop itself. */
  float value(const Node& node, PropId prop) const { return paint_value(node, *live_, prop); }

  /**
   * The reach of a text line from its box, in device pixels. The ink goes past the box by the
   * face's glyph bounds, and a line can be wider than its box (a narrow column, a shrunk flex
   * item), so the right edge uses the longer of the box and the most advance N bytes can add up to.
   */
  Span text_reach(const Node& node, float width, const text::FontMetrics& face,
                  const TextOrigin& origin) const {
    const float reach = std::max(width, static_cast<float>(text_bytes(node)) * face.max_advance);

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

  /** Adds what a clipping node's descendants reach, cut by its box (null: not clipping). */
  static void unite_inside(SubtreeBounds& into, const Span& span, const Span* box) {
    if (box == nullptr) {
      unite(into, span);

      return;
    }

    const Span cut = intersect(span, *box);

    if (has_area(cut)) unite(into, cut);
  }

  /**
   * The cached reach of a node's subtree at this scale, made now when a change cleared it. It is
   * made children first, so a node whose bounds are set has every descendant's set too. The reach
   * is in the node's own space: its own transform is the parent's to apply.
   */
  const SubtreeBounds& bounds_of(std::uint32_t index) {
    const Node& node = *tree_->node(index);
    SubtreeBounds& made = node.bounds;

    if (made.scale == scale_) return made;
    made = {.scale = scale_, .nodes = 1};
    const float width = node.rect.width * scale_;
    const float height = node.rect.height * scale_;

    // A clip cuts what is under it at its box; the fringe of its edge is inside the slack.
    const Span box{
        .left = -kCullSlack,
        .top = -kCullSlack,
        .right = width + kCullSlack,
        .bottom = height + kCullSlack,
    };

    const Span* cut = node.clips ? &box : nullptr;

    if (has_box_paint(node)) {
      unite(made, own_reach(node, width, height, {.unit = scale_, .x = scale_, .y = scale_}));
      made.drawing = 1;
    }

    if (node.type == ElementType::kText) {
      const auto weight = static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight));

      const text::FontMetrics face =
          font_->metrics(node.props.f32(PropId::kFontSize) * scale_, weight);

      const Rect local{.width = node.rect.width, .height = node.rect.height};

      unite_inside(made, text_reach(node, width, face, text_origin(node, local, face, scale_)),
                   cut);
      made.drawing = 1;

      return made;
    }

    made.kids.reserve(node.children.size());

    for (const std::uint32_t child : node.children) add_kid(made, child, cut);

    return made;
  }

  /** A child that is walked, not bounded: a live transform leaves its parent's reach open. */
  static void add_walked(SubtreeBounds& made, std::uint32_t child, bool live, const Span* cut) {
    made.kids.push_back({.index = child, .walk = true});

    if (!live) return;

    if (cut == nullptr) {
      made.live_below = true;
    } else {
      unite(made, *cut);
    }
  }

  /** The child's reach through its own transform, in the parent's space. */
  KidReach mapped_kid(std::uint32_t child, const Node& below, const NodeTransform& own) {
    const SubtreeBounds& reach = bounds_of(child);

    const float shift_x =
        (below.rect.x + own.translate_x + grow(own.scale_x, own.origin_x, below.rect.width)) *
        scale_;

    const float shift_y =
        (below.rect.y + own.translate_y + grow(own.scale_y, own.origin_y, below.rect.height)) *
        scale_;

    const float first_x = shift_x + (own.scale_x * reach.left);
    const float second_x = shift_x + (own.scale_x * reach.right);
    const float first_y = shift_y + (own.scale_y * reach.top);
    const float second_y = shift_y + (own.scale_y * reach.bottom);

    return {
        .index = child,
        .left = std::min(first_x, second_x),
        .top = std::min(first_y, second_y),
        .right = std::max(first_x, second_x),
        .bottom = std::max(first_y, second_y),
        .nodes = reach.nodes,
        .drawing = reach.drawing,
        .walk = reach.live_below,
        .empty = reach.empty,
    };
  }

  /** Adds one child to its parent's bounds; cut is the parent's box when the parent clips. */
  void add_kid(SubtreeBounds& made, std::uint32_t child, const Span* cut) {
    const Node& below = *tree_->node(child);
    const NodeTransform own = transform_of(below, *live_);

    // A transform bound to a live slot changes every frame, and a scale of 0 draws nothing: both
    // are walked, not bounded.
    if (live_transformed(below) || own.scale_x == 0.0F || own.scale_y == 0.0F) {
      add_walked(made, child, live_transformed(below), cut);

      return;
    }

    const KidReach kid = mapped_kid(child, below, own);

    made.live_below = made.live_below || (cut == nullptr && kid.walk);
    made.nodes += kid.nodes;
    made.drawing += kid.drawing;
    made.kids.push_back(kid);

    if (cut != nullptr && kid.walk) unite(made, *cut);

    if (!kid.empty) {
      unite_inside(
          made, {.left = kid.left, .top = kid.top, .right = kid.right, .bottom = kid.bottom}, cut);
    }
  }

  /** How far a scale moves a box's top left: the origin stays where it is. */
  static float grow(float factor, float origin, float extent) {
    return (1.0F - factor) * origin * extent;
  }

  /**
   * Skips a child's whole subtree when nothing it can draw is on the window or inside the clip;
   * frame is the parent's. A child with a live-transformed descendant is walked instead (its
   * place is not in the bounds), and its own children then get this same test.
   */
  bool kid_outside(const KidReach& kid, const Frame& frame, const Clip& clip) {
    const float x = frame.tx * scale_;
    const float y = frame.ty * scale_;
    const float first_x = x + (frame.sx * kid.left);
    const float second_x = x + (frame.sx * kid.right);
    const float first_y = y + (frame.sy * kid.top);
    const float second_y = y + (frame.sy * kid.bottom);

    if (!kid.empty && !outside(
                          {
                              .left = std::min(first_x, second_x) - kCullSlack,
                              .top = std::min(first_y, second_y) - kCullSlack,
                              .right = std::max(first_x, second_x) + kCullSlack,
                              .bottom = std::max(first_y, second_y) + kCullSlack,
                          },
                          clip)) {
      return false;
    }

    skip(kid);

    return true;
  }

  /** True when nothing of `span` is on the window or inside the clip. */
  bool outside(const Span& span, const Clip& clip) const {
    if (!cull_) return false;

    if (span.right <= 0 || span.bottom <= 0 || span.left >= static_cast<float>(viewport_.width) ||
        span.top >= static_cast<float>(viewport_.height)) {
      return true;
    }

    return clip.active &&
           (span.right <= clip.rect.left - kCullSlack ||
            span.bottom <= clip.rect.top - kCullSlack ||
            span.left >= clip.rect.right + kCullSlack || span.top >= clip.rect.bottom + kCullSlack);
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
  static float shadow_sigma(const Node& node, float unit) {
    return std::min(node.props.f32(PropId::kShadowBlur) * unit * 0.5F, kMaxShadowSigma);
  }

  /** Where the node's own box and shadow reach, in device pixels from the box's top left. */
  static Span own_reach(const Node& node, float width, float height, const Scaling& scaling) {
    Span reach{.left = 0, .top = 0, .right = width, .bottom = height};

    if (!shadow_visible(node)) return reach;

    const float grow = (node.props.f32(PropId::kShadowSpread) * scaling.unit) +
                       (kShadowSigmas * shadow_sigma(node, scaling.unit)) + kCullSlack;

    const float x = node.props.f32(PropId::kShadowX) * scaling.x;
    const float y = node.props.f32(PropId::kShadowY) * scaling.y;

    reach.left = std::min(reach.left, x - grow);
    reach.top = std::min(reach.top, y - grow);
    reach.right = std::max(reach.right, reach.right + x + grow);
    reach.bottom = std::max(reach.bottom, reach.bottom + y + grow);

    return reach;
  }

  /**
   * The four corner radii in device pixels: the corner's own prop when set, else radius. Scaled
   * down together, as CSS does, by the smallest factor that makes every pair of neighbours fit its
   * side, so two big radii never overlap. A mirrored axis swaps the corners.
   */
  static gpu::Float4 corner_radii(const Node& node, const Rect& device, const View& view) {
    const float base = node.props.f32(PropId::kRadius) * view.scaling.unit;

    const auto pick = [&](PropId corner) {
      return std::max(0.0F,
                      node.props.has(corner) ? node.props.f32(corner) * view.scaling.unit : base);
    };

    gpu::Float4 radii{
        .x = pick(PropId::kRadiusTopLeft),
        .y = pick(PropId::kRadiusTopRight),
        .z = pick(PropId::kRadiusBottomRight),
        .w = pick(PropId::kRadiusBottomLeft),
    };

    if (view.flip_x) {
      std::swap(radii.x, radii.y);
      std::swap(radii.w, radii.z);
    }

    if (view.flip_y) {
      std::swap(radii.x, radii.w);
      std::swap(radii.y, radii.z);
    }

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

  /** The gradient direction for an angle in degrees (0 up, 90 right, 180 down), as a unit vector,
   * mirrored with the box. */
  static gpu::Float4 gradient_of(const Node& node, const View& view) {
    constexpr float kExact = 1.0E-7F;

    const double angle = static_cast<double>(node.props.f32(PropId::kGradientAngle)) *
                         static_cast<double>(kDegreesToRadians);

    const auto clean = [](double component) {
      const auto narrowed = static_cast<float>(component);

      return std::abs(narrowed) < kExact ? 0.0F : narrowed;
    };

    const float from = std::clamp(node.props.f32(PropId::kGradientFromStop), 0.0F, 1.0F);
    const float to = std::clamp(node.props.f32(PropId::kGradientToStop), from, 1.0F);
    const float x = clean(std::sin(angle));
    const float y = clean(-std::cos(angle));

    return {.x = view.flip_x ? -x : x, .y = view.flip_y ? -y : y, .z = from, .w = to};
  }

  /** The part of the box fill_level shows: from the node's own bottom up. */
  static Rect shown_of(const Rect& box, float level, bool flip_y) {
    return {
        .x = box.x,
        .y = flip_y ? box.y : box.y + (box.height * (1.0F - level)),
        .width = box.width,
        .height = box.height * level,
    };
  }

  /** The box to draw: the part shown_of gives. */
  Placed placed(const View& view, float level) const {
    const Rect rect = scaled(shown_of(view.box, level, view.flip_y));

    if (!view.exact) return {.rect = rect};
    Edges edges = *view.exact;
    const double hidden = (edges.bottom - edges.top) * (1.0 - static_cast<double>(level));

    if (view.flip_y) {
      edges.bottom -= hidden;
    } else {
      edges.top += hidden;
    }

    return {.rect = rect, .exact = edges};
  }

  /** Draws the node's shadow, then its box: a fill (or gradient) with a border, in one instance. */
  Emission paint_box(const Node& node, const Draw& draw) {
    if (!has_box_paint(node)) return Emission::kNone;
    const View& view = draw.view;
    const Rect device = scaled(view.box);

    if (outside(translated(own_reach(node, device.width, device.height, view.scaling), device),
                draw.clip)) {
      return Emission::kCulled;
    }

    const float level = std::clamp(value(node, PropId::kFillLevel), 0.0F, 1.0F);

    // The box covers the bottom part of its height that fill_level says: a meter's bar.
    const Placed shown = placed(view, level);

    // A box with no area draws nothing: a zero-size quad has no distance field to evaluate.
    if (!(shown.rect.width > 0.0F) || !(shown.rect.height > 0.0F)) return Emission::kNone;
    const gpu::Float4 radii = corner_radii(node, shown.rect, view);
    bool drew = false;

    if (shadow_visible(node)) drew = emit_shadow(node, shown, radii, draw);

    if (node.props.has(PropId::kFill) || border_visible(node)) {
      emit_box(node, shown, radii, draw);
      drew = true;
    }

    return drew ? Emission::kDrawn : Emission::kNone;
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

  void emit_box(const Node& node, const Placed& box, const gpu::Float4& radii, const Draw& draw) {
    const bool gradient = node.props.has(PropId::kFill) && node.props.has(PropId::kGradientTo);

    const float border =
        border_visible(node) ? node.props.f32(PropId::kBorderWidth) * draw.view.scaling.unit : 0.0F;

    gpu::PaintInstance instance{
        .rect = box.rect,
        .radii = radii,
        .fill =
            node.props.has(PropId::kFill) ? rgba8_of(node.props.u32(PropId::kFill)) : gpu::Rgba8{},
        .border_color = rgba8_of(node.props.u32(PropId::kBorderColor)),
        .border_width = border,
        .opacity = draw.opacity,
    };

    if (gradient) {
      instance.gradient = gradient_of(node, draw.view);
      instance.fill_to = rgba8_of(node.props.u32(PropId::kGradientTo));
      instance.flags |= gpu::kFlagGradient;
    }

    if (box.exact) {
      instance.rect = cut_box(*box.exact, std::max(largest(radii), border), viewport_);

      if (gradient) {
        instance.gradient = cut_gradient(instance.gradient, *box.exact, instance.rect);
      }
    }

    apply_clip(instance, draw.clip);
    scene_->rects.push_back(instance);
    extend_run(gpu::DrawKind::kRects);
  }

  /**
   * The shadow is one instance drawn before its box: the box shifted by the offset and grown by the
   * spread (a radius grows with it, but a square corner stays square), blurred in the shader. A
   * shadow with no area is not drawn.
   */
  bool emit_shadow(const Node& node, const Placed& box, const gpu::Float4& radii,
                   const Draw& draw) {
    const Rect& rect = box.rect;
    const Scaling& scaling = draw.view.scaling;
    const float spread = node.props.f32(PropId::kShadowSpread) * scaling.unit;

    const float shift_x = node.props.f32(PropId::kShadowX) * scaling.x;
    const float shift_y = node.props.f32(PropId::kShadowY) * scaling.y;

    const Rect grown{
        .x = rect.x + shift_x - spread,
        .y = rect.y + shift_y - spread,
        .width = rect.width + (2.0F * spread),
        .height = rect.height + (2.0F * spread),
    };

    if (!(grown.width > 0.0F) || !(grown.height > 0.0F)) return false;

    const auto spread_radius = [spread](float radius) {
      return radius > 0.0F ? std::max(radius + spread, 0.0F) : 0.0F;
    };

    const gpu::Float4 corners{
        .x = spread_radius(radii.x),
        .y = spread_radius(radii.y),
        .z = spread_radius(radii.z),
        .w = spread_radius(radii.w),
    };

    gpu::PaintInstance instance{
        .rect = grown,
        .radii = corners,
        .fill = rgba8_of(node.props.u32(PropId::kShadowColor)),
        .opacity = draw.opacity,
        .blur = shadow_sigma(node, scaling.unit),
        .flags = gpu::kFlagShadow,
    };

    if (box.exact) {
      const Edges exact{
          .left = box.exact->left + shift_x - spread,
          .top = box.exact->top + shift_y - spread,
          .right = box.exact->right + shift_x + spread,
          .bottom = box.exact->bottom + shift_y + spread,
      };

      instance.rect =
          cut_box(exact, std::max(largest(corners), kShadowSigmas * instance.blur), viewport_);
    }

    apply_clip(instance, draw.clip);
    scene_->rects.push_back(instance);
    extend_run(gpu::DrawKind::kRects);

    return true;
  }

  /**
   * The pen origin and baseline of a text element. The glyph bitmaps carry no sub-pixel offset, so
   * the pen starts on a whole pixel, and the line's extra height (line_height above the font's
   * own) is split above and below the glyphs. Culling and drawing both use this.
   */
  TextOrigin text_origin(const Node& node, const Rect& box, const text::FontMetrics& face,
                         float unit) const {
    const float natural = face.ascent + face.descent;

    const float line =
        node.props.has(PropId::kLineHeight) ? node.props.f32(PropId::kLineHeight) * unit : natural;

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

  /** The box's left and right edges, whole pixels, and the same for top and bottom: the glyphs'. */
  Span line_box(const Rect& box) const {
    return {
        .left = std::round(box.x * scale_),
        .top = std::round(box.y * scale_),
        .right = std::round((box.x + box.width) * scale_),
        .bottom = std::round((box.y + box.height) * scale_),
    };
  }

  /** A reach of an unmirrored line, flipped inside the box on a mirrored axis. */
  Span mirrored(const Span& reach, const View& view) const {
    const Span edges = line_box(view.box);
    Span out = reach;

    if (view.flip_x) {
      out.left = edges.left + edges.right - reach.right;
      out.right = edges.left + edges.right - reach.left;
    }

    if (view.flip_y) {
      out.top = edges.top + edges.bottom - reach.bottom;
      out.bottom = edges.top + edges.bottom - reach.top;
    }

    return out;
  }

  Emission paint_text(const Node& node, const Draw& draw) {
    const View& view = draw.view;
    const auto weight = static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight));
    const float pixel_size = node.props.f32(PropId::kFontSize) * view.scaling.unit;
    const text::FontMetrics face = font_->metrics(pixel_size, weight);
    const TextOrigin origin = text_origin(node, view.box, face, view.scaling.unit);

    // The face's glyph bounds and the line's advance bound the ink; a clip bounds it too.
    const Span reach = mirrored(text_reach(node, view.box.width * scale_, face, origin), view);

    if (outside(reach, draw.clip)) return Emission::kCulled;
    const text::TextLayout* shaped = font_->cached(node.text_ref, pixel_size);

    if (shaped == nullptr) {
      const auto made =
          font_->shape(text_content(*tree_, node), pixel_size, weight, &node.text_ref);

      if (!made) return Emission::kDrawn;
      shaped = *made;
    }

    emit_glyphs(node, origin, *shaped, draw);

    return Emission::kDrawn;
  }

  void emit_glyphs(const Node& node, const TextOrigin& origin, const text::TextLayout& shaped,
                   const Draw& draw) {
    const gpu::Rgba8 color = rgba8_of(node.props.u32(PropId::kTextColor));
    const Span edges = line_box(draw.view.box);

    for (const text::GlyphQuad& glyph : shaped.glyphs) {
      Rect rect = glyph.rect;
      Rect uv = glyph.uv;

      rect.x += origin.x;
      rect.y += origin.baseline;

      // A mirrored glyph is placed on the other side of the box and read backwards: a negative
      // extent from the far texel, which the shader rounds exactly (D-50).
      if (draw.view.flip_x) {
        rect.x = edges.left + edges.right - rect.x - rect.width;
        uv.x += uv.width;
        uv.width = -uv.width;
      }

      if (draw.view.flip_y) {
        rect.y = edges.top + edges.bottom - rect.y - rect.height;
        uv.y += uv.height;
        uv.height = -uv.height;
      }

      gpu::GlyphInstance instance{.rect = rect, .uv = uv, .color = color, .opacity = draw.opacity};

      apply_clip(instance, draw.clip);
      scene_->glyphs.push_back(instance);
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
  std::vector<NodeSpan>* spans_;
  std::vector<std::uint32_t>* bound_;
  PaintStats stats_;
};

}  // namespace

void paint(const Tree& tree, const LiveSlots& live, text::FontEngine& font, PixelSize viewport,
           float scale, const Color& clear, PaintFrame& frame, const PaintOptions& options) {
  font.begin_frame(scale);
  gpu::Scene& scene = frame.order;

  const auto begin = [&] {
    scene.rects.clear();
    scene.glyphs.clear();
    scene.runs.clear();
    frame.spans.assign(tree.slot_count(), NodeSpan{});
    frame.live.clear();
  };

  frame.atlas_reset = false;
  frame.scale = scale;
  frame.cull = options.cull;
  scene.viewport = viewport;
  scene.clear = clear;
  begin();
  Painter painter(&tree, &live, &font, scale, viewport, options.cull, &frame);

  painter.paint_node(Tree::root_index(), Frame{}, 1.0F, Clip{});

  // A full atlas was emptied while painting: glyph rectangles already in the scene point at
  // pixels that are gone, so the frame is made again against the fresh atlas.
  if (font.atlas_reset_since_frame()) {
    frame.atlas_reset = true;
    font.begin_retry();
    begin();
    painter.reset_stats();
    painter.paint_node(Tree::root_index(), Frame{}, 1.0F, Clip{});
  }

  if (options.stats == nullptr) return;
  const auto runs = static_cast<std::uint32_t>(scene.runs.size());

  *options.stats = painter.stats();
  options.stats->rects = static_cast<std::uint32_t>(scene.rects.size());
  options.stats->glyphs = static_cast<std::uint32_t>(scene.glyphs.size());
  options.stats->runs_before = runs;
  options.stats->runs_after = runs;
}

}  // namespace scx::tree
