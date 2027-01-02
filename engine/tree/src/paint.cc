#include "scx/tree/paint.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <numbers>
#include <span>
#include <utility>
#include <vector>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/transform.h"
#include "text_spec.h"

namespace scx::tree {

namespace {

/** Pixels of slack around every test, for glyph rounding and the filtering at a quad's edge. */
constexpr float kCullSlack = 2.0F;

/** A text's reach besides: its origin and its lines are rounded to whole pixels. */
constexpr float kTextSlack = 2.0F;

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

/** A whole-pixel place in the window. */
struct Origin {
  float x = 0;
  float y = 0;
};

/**
 * The clip in force: the intersection of the clipping ancestors' boxes in device pixels, and the
 * one corner radius the instance can carry. Nothing under an empty clip is drawn.
 */
struct Clip {
  bool active = false;
  bool empty = false;
  Span rect;
  float radius = 0;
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
};

/** A shadow's offset from its box, in device pixels. */
struct Offset {
  float x = 0;
  float y = 0;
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

Rect rect_of(const Span& span) {
  return {
      .x = span.left,
      .y = span.top,
      .width = span.right - span.left,
      .height = span.bottom - span.top,
  };
}

Span intersect(const Span& first, const Span& second) {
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
  instance.clip = rect_of(clip.rect);
  instance.clip_radius = clip.radius;
  instance.flags |= gpu::kFlagClip;
}

void apply_clip(gpu::GlyphInstance& instance, const Clip& clip) {
  if (!clip.active) return;
  instance.clip = rect_of(clip.rect);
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
        texel_(1.0F / static_cast<float>(font->atlas().size.width)),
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

    return view;
  }

  /** The clip of a node with `clip` set, inside the clip already in force. */
  Clip narrowed(const Clip& outer, const Node& node, const View& view) const {
    const Rect device = scaled(view.box);
    const Span mine = span_of(device);
    float radius = largest(corner_radii(node, device, view));

    // A planted bug (tear): a nested clip is rounded by the radius of the clip above it, not its
    // own. A clip with none above keeps its own, so rounded clips are still drawn and counted.
    if (outer.active && planted::active(planted::kPaintClipRadiusOfAbove)) radius = outer.radius;
    const Span cut = outer.active ? intersect(mine, outer.rect) : mine;

    return {
        .active = true,
        .empty = !has_area(cut),
        .rect = cut,
        .radius = outer.active ? intersection_radius(cut, mine, radius, outer) : radius,
    };
  }

  /** A prop's number: the live slot it is bound to when there is one, else the prop itself. */
  float value(const Node& node, PropId prop) const { return paint_value(node, *live_, prop); }

  /**
   * What a text's ink can cover, in device pixels from the corner of its box inside the padding.
   * From what layout measured at scale 1, so it costs no look at the text, whatever the scale and
   * the alignment. Advances are rounded to 1/64 px at each size again, so a line can be a little
   * longer than layout's times the scale: an eighth of a pixel for each em is more than that.
   */
  static Span text_reach(const Node& node, const TextLines& lines, const TextScale& scale) {
    const float unit = scale.unit;
    const float em = node.props.f32(PropId::kFontSize) * std::min(unit, 1.0F);
    float widest = lines.widest * unit * (1.0F + (em > 0.0F ? 0.125F / em : 0.0F));

    // An ellipsis is whole even in a box that is narrower; three full stops are under two ems.
    if (node.props.u32(PropId::kTextOverflow) != 0) {
      widest = std::max(widest, 2.0F * node.props.f32(PropId::kFontSize) * unit);
    }

    const float free = (lines.width * scale.across) - widest;
    const float height = static_cast<float>(lines.count) * lines.line_height * unit;

    return {
        .left = std::min(free, 0.0F) - (lines.over_left * unit) - kTextSlack,
        .top = -(lines.over_up * unit) - kTextSlack,
        .right = widest + std::max(free, 0.0F) + (lines.over_right * unit) + kTextSlack,
        .bottom = height + (lines.over_down * unit) + kTextSlack,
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
      const TextLines lines = node.text_place != nullptr ? node.text_place->lines : TextLines{};
      const Rect corner{.x = lines.left * scale_, .y = lines.top * scale_};
      const Span reach = text_reach(node, lines, {.unit = scale_, .across = scale_});

      unite_inside(made, translated(reach, corner), cut);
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

  /** Culling and drawing both take the offset from here, so a fault in it leaves them agreeing. */
  static Offset shadow_offset(const Node& node, const Scaling& scaling) {
    float across = node.props.f32(PropId::kShadowX);
    float down = node.props.f32(PropId::kShadowY);

    // A planted bug (tear): the two offsets change places.
    if (planted::active(planted::kPaintShadowAxisSwapped)) std::swap(across, down);

    return {.x = across * scaling.x, .y = down * scaling.y};
  }

  /** Where the node's own box and shadow reach, in device pixels from the box's top left. */
  static Span own_reach(const Node& node, float width, float height, const Scaling& scaling) {
    Span reach{.left = 0, .top = 0, .right = width, .bottom = height};

    if (!shadow_visible(node)) return reach;

    const float grow = (node.props.f32(PropId::kShadowSpread) * scaling.unit) +
                       (kShadowSigmas * shadow_sigma(node, scaling.unit)) + kCullSlack;

    const auto [x, y] = shadow_offset(node, scaling);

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
   * mirrored and turned with the box. */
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
    double across = std::sin(angle);
    double down = -std::cos(angle);
    const double wide = std::abs(view.frame.sx);
    const double tall = std::abs(view.frame.sy);

    // Only an unequal scale turns the line: normalizing under an equal one could move its last bit.
    if (wide != tall) {
      const double length = std::hypot(across / wide, down / tall);

      across = across / wide / length;
      down = down / tall / length;
    }

    const float x = clean(across);
    const float y = clean(down);

    // A planted bug (tear): a mirrored box keeps the gradient's direction.
    const bool mirrors = !planted::active(planted::kPaintGradientUnmirrored);

    return {
        .x = mirrors && view.flip_x ? -x : x,
        .y = mirrors && view.flip_y ? -y : y,
        .z = from,
        .w = to,
    };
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
    const Rect shown_device = scaled(shown_of(view.box, level, view.flip_y));

    // A box with no area draws nothing: a zero-size quad has no distance field to evaluate.
    if (!(shown_device.width > 0.0F) || !(shown_device.height > 0.0F)) return Emission::kNone;
    const gpu::Float4 radii = corner_radii(node, shown_device, view);
    bool drew = false;

    if (shadow_visible(node)) drew = emit_shadow(node, shown_device, radii, draw);

    if (node.props.has(PropId::kFill) || border_visible(node)) {
      emit_box(node, shown_device, radii, draw);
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

  void emit_box(const Node& node, const Rect& rect, const gpu::Float4& radii, const Draw& draw) {
    const bool gradient = node.props.has(PropId::kFill) && node.props.has(PropId::kGradientTo);

    float unit = draw.view.scaling.unit;

    // A planted bug (tear): a border's width stays in points on a scaled device.
    if (planted::active(planted::kPaintBorderUnscaled)) unit /= scale_;

    // Not one min of a list: MSVC makes that a library call, for every box.
    const float half = std::min(rect.width, rect.height) / 2.0F;

    const float border =
        border_visible(node) ? std::min(node.props.f32(PropId::kBorderWidth) * unit, half) : 0.0F;

    gpu::PaintInstance instance{
        .rect = rect,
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

    apply_clip(instance, draw.clip);
    scene_->rects.push_back(instance);
    extend_run(gpu::DrawKind::kRects);
  }

  /**
   * The shadow is one instance drawn before its box: the box shifted by the offset and grown by the
   * spread (a radius grows with it, but a square corner stays square), blurred in the shader. A
   * shadow with no area is not drawn.
   */
  bool emit_shadow(const Node& node, const Rect& rect, const gpu::Float4& radii, const Draw& draw) {
    const Scaling& scaling = draw.view.scaling;
    const float spread = node.props.f32(PropId::kShadowSpread) * scaling.unit;

    const Offset offset = shadow_offset(node, scaling);

    const Rect grown{
        .x = rect.x + offset.x - spread,
        .y = rect.y + offset.y - spread,
        .width = rect.width + (2.0F * spread),
        .height = rect.height + (2.0F * spread),
    };

    if (!(grown.width > 0.0F) || !(grown.height > 0.0F)) return false;

    const auto spread_radius = [spread](float radius) {
      return radius > 0.0F ? std::max(radius + spread, 0.0F) : 0.0F;
    };

    gpu::PaintInstance instance{
        .rect = grown,
        .radii =
            {
                .x = spread_radius(radii.x),
                .y = spread_radius(radii.y),
                .z = spread_radius(radii.z),
                .w = spread_radius(radii.w),
            },
        .fill = rgba8_of(node.props.u32(PropId::kShadowColor)),
        .opacity = draw.opacity,
        .blur = shadow_sigma(node, scaling.unit),
        .flags = gpu::kFlagShadow,
    };

    apply_clip(instance, draw.clip);
    scene_->rects.push_back(instance);
    extend_run(gpu::DrawKind::kRects);

    return true;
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
    if (!view.flip_x && !view.flip_y) return reach;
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

    if (node.text_place == nullptr) return Emission::kNone;
    TextPlace& place = *node.text_place;
    TextFound& found = place.found;

    const TextScale scale{
        .unit = view.scaling.unit,
        .across = std::abs(view.scaling.x),
    };

    // The corner of the box inside the padding, before a mirror turns it over.
    const Origin corner{
        .x = (view.box.x * scale_) + (place.lines.left * scale.across),
        .y = (view.box.y * scale_) + (place.lines.top * std::abs(view.scaling.y)),
    };

    if (found.unit != scale.unit || found.across != scale.across) {
      found = found_at(node, place, scale);
    }

    const Span reach{
        .left = corner.x + found.left,
        .top = corner.y + found.top,
        .right = corner.x + found.right,
        .bottom = corner.y + found.bottom,
    };

    if (outside(mirrored(reach, view), draw.clip)) return Emission::kCulled;
    const text::Layout* kept = found.laid_out ? font_->cached(found.ref) : nullptr;

    // Glyph bitmaps carry no sub-pixel offset, so the pen starts on a whole pixel. The first
    // baseline is rounded in the window and the other lines keep the distances that the layout
    // gives them: lines must not move against each other as a text scrolls.
    const Origin pen{
        .x = std::round(corner.x) + found.line_x,
        .y = std::round(corner.y + found.half_leading + found.ascent),
    };

    const std::span<const text::PlacedGlyph> ready =
        kept != nullptr ? kept->ready_glyphs() : std::span<const text::PlacedGlyph>();

    if (!ready.empty()) {
      emit_glyphs(node, pen, ready, draw);

      return Emission::kDrawn;
    }

    const text::Layout& layout = kept != nullptr ? *kept : lay_out(node, place, scale);
    const text::Line& first = layout.lines().front();

    const Origin origin{.x = std::round(corner.x), .y = pen.y - static_cast<float>(first.baseline)};

    found.line_x = static_cast<float>(first.x);
    emit_lines(layout, layout.lines(), origin, node, draw);

    return Emission::kDrawn;
  }

  /** What paint keeps with a text for a scale. Its layout is not asked for yet: it may be culled.
   */
  TextFound found_at(const Node& node, const TextPlace& place, const TextScale& scale) const {
    const Span reach = text_reach(node, place.lines, scale);

    const text::FontMetrics face =
        font_->metrics(node.props.f32(PropId::kFontSize) * scale.unit,
                       static_cast<std::uint32_t>(node.props.f32(PropId::kFontWeight)));

    const float natural = face.ascent + face.descent;

    // The line's extra height is split above and below the glyphs.
    const float line = node.props.has(PropId::kLineHeight)
                           ? node.props.f32(PropId::kLineHeight) * scale.unit
                           : natural;

    return {
        .unit = scale.unit,
        .across = scale.across,
        .left = reach.left,
        .top = reach.top,
        .right = reach.right,
        .bottom = reach.bottom,
        .half_leading = (line - natural) / 2,
        .ascent = face.ascent,
        .ref = place.found.ref,
    };
  }

  /** The text's lines at the size they are painted at. Only a text whose own layout is not there
   * any more, or is not for these lines, is read and looked up by its bytes. */
  const text::Layout& lay_out(const Node& node, TextPlace& place, const TextScale& scale) {
    const text::TextStyle style = text_style(node.props, scale.unit);

    const text::LineSpec spec = text_lines(node.props, place.lines, scale,
                                           text_line_height(node.props, *font_, scale.unit));

    place.found.laid_out = true;
    const text::Layout* kept = font_->cached(place.found.ref, style, spec);

    return kept != nullptr
               ? *kept
               : *font_->layout(text_content(*tree_, node), style, spec, &place.found.ref);
  }

  /** The lines that can have ink on the window and inside the clip. */
  std::span<const text::Line> seen_lines(const text::Layout& layout,
                                         std::span<const text::Line> lines, const Origin& origin,
                                         const Draw& draw) const {
    if (!cull_ || lines.size() == 1) return lines;

    const Span window{
        .right = static_cast<float>(viewport_.width),
        .bottom = static_cast<float>(viewport_.height),
    };

    const Span cut = draw.clip.active ? intersect(window, draw.clip.rect) : window;
    const Span band = mirrored(cut, draw.view);
    const text::LineOverhang over = layout.overhang();
    const float above = band.top - origin.y - static_cast<float>(over.down) - kCullSlack;
    const float below = band.bottom - origin.y + static_cast<float>(over.up) + kCullSlack;

    const auto top = [](const text::Line& line) { return static_cast<float>(line.top); };

    // The last line that starts at the band or above it can reach into it.
    const auto after = std::ranges::upper_bound(lines, above, {}, top);
    const auto first = after == lines.begin() ? after : std::prev(after);
    const auto last = std::ranges::lower_bound(first, lines.end(), below, {}, top);

    return {first, last};
  }

  void emit_lines(const text::Layout& layout, std::span<const text::Line> lines,
                  const Origin& origin, const Node& node, const Draw& draw) {
    for (const text::Line& line : seen_lines(layout, lines, origin, draw)) {
      const Origin pen{
          .x = origin.x + static_cast<float>(line.x),
          .y = origin.y + static_cast<float>(line.baseline),
      };

      emit_glyphs(node, pen, layout.glyphs(line), draw);
    }
  }

  void emit_glyphs(const Node& node, const Origin& pen, std::span<const text::PlacedGlyph> glyphs,
                   const Draw& draw) {
    if (glyphs.empty()) return;

    // The same for every glyph of the line, but for the place.
    gpu::GlyphInstance instance{
        .color = rgba8_of(node.props.u32(PropId::kTextColor)),
        .opacity = draw.opacity,
    };

    apply_clip(instance, draw.clip);
    const std::size_t first = scene_->glyphs.size();

    scene_->glyphs.resize(first + glyphs.size());
    const std::span<gpu::GlyphInstance> added = std::span(scene_->glyphs).subspan(first);
    auto out = added.begin();

    for (const text::PlacedGlyph& glyph : glyphs) {
      const auto [rect, uv] = glyph.quad(texel_);

      instance.rect = rect;
      instance.rect.x += pen.x;
      instance.rect.y += pen.y;
      instance.uv = uv;
      *out++ = instance;
    }

    extend_run(gpu::DrawKind::kGlyphs, static_cast<std::uint32_t>(glyphs.size()));

    if (draw.view.flip_x || draw.view.flip_y) mirror(added, draw.view);
  }

  /** A mirrored glyph is placed on the other side of the box and read backwards: a negative extent
   * from the far texel, which the shader rounds exactly (D-50). */
  void mirror(std::span<gpu::GlyphInstance> glyphs, const View& view) const {
    const Span edges = line_box(view.box);

    for (gpu::GlyphInstance& glyph : glyphs) {
      if (view.flip_x) {
        glyph.rect.x = edges.left + edges.right - glyph.rect.x - glyph.rect.width;
        glyph.uv.x += glyph.uv.width;
        glyph.uv.width = -glyph.uv.width;
      }

      if (view.flip_y) {
        glyph.rect.y = edges.top + edges.bottom - glyph.rect.y - glyph.rect.height;
        glyph.uv.y += glyph.uv.height;
        glyph.uv.height = -glyph.uv.height;
      }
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

  /** Takes note of the last `count` instances of a kind. */
  void extend_run(gpu::DrawKind kind, std::uint32_t count = 1) {
    const auto position = static_cast<std::uint32_t>(
        (kind == gpu::DrawKind::kRects ? scene_->rects.size() : scene_->glyphs.size()) - count);

    if (!scene_->runs.empty() && scene_->runs.back().kind == kind) {
      scene_->runs.back().count += count;

      return;
    }

    scene_->runs.push_back({.kind = kind, .first = position, .count = count});
  }

  const Tree* tree_;
  const LiveSlots* live_;
  text::FontEngine* font_;
  float scale_;
  PixelSize viewport_;
  bool cull_;
  /** One texel of the glyph atlas, in texture coordinates. */
  float texel_;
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
