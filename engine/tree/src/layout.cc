#include "scx/tree/layout.h"

#include <yoga/Yoga.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/schema_info.h"
#include "text_spec.h"

namespace scx::tree {

namespace {

constexpr float kUndefined = std::numeric_limits<float>::quiet_NaN();

struct YogaNodeDeleter {
  void operator()(YGNodeRef node) const { YGNodeFree(node); }
};

struct YogaConfigDeleter {
  void operator()(YGConfigRef config) const { YGConfigFree(config); }
};

struct SizeProp {
  using Setter = void (*)(YGNodeRef, float);

  constexpr SizeProp(PropId points_prop, PropId percent_prop, Setter points_setter,
                     Setter percent_setter, void (*auto_setter)(YGNodeRef))
      : points(points_prop),
        percent(percent_prop),
        set_points(points_setter),
        set_percent(percent_setter),
        set_auto(auto_setter) {}

  PropId points;
  PropId percent;
  Setter set_points;
  Setter set_percent;
  void (*set_auto)(YGNodeRef);
};

struct LimitProp {
  constexpr LimitProp(PropId limit_prop, void (*setter)(YGNodeRef, float))
      : prop(limit_prop), set_points(setter) {}

  PropId prop;
  void (*set_points)(YGNodeRef, float);
};

struct EdgeProp {
  constexpr EdgeProp(PropId edge_prop, YGEdge which) : prop(edge_prop), edge(which) {}

  PropId prop;
  YGEdge edge;
};

constexpr std::array<SizeProp, 2> kSizes{
    {
        {
            PropId::kWidth,
            PropId::kWidthPercent,
            YGNodeStyleSetWidth,
            YGNodeStyleSetWidthPercent,
            YGNodeStyleSetWidthAuto,
        },
        {
            PropId::kHeight,
            PropId::kHeightPercent,
            YGNodeStyleSetHeight,
            YGNodeStyleSetHeightPercent,
            YGNodeStyleSetHeightAuto,
        },
    },
};

constexpr std::array<LimitProp, 4> kLimits{
    {
        {PropId::kMinWidth, YGNodeStyleSetMinWidth},
        {PropId::kMinHeight, YGNodeStyleSetMinHeight},
        {PropId::kMaxWidth, YGNodeStyleSetMaxWidth},
        {PropId::kMaxHeight, YGNodeStyleSetMaxHeight},
    },
};

constexpr std::array<EdgeProp, 5> kPaddings{
    {
        {PropId::kPadding, YGEdgeAll},
        {PropId::kPaddingLeft, YGEdgeLeft},
        {PropId::kPaddingTop, YGEdgeTop},
        {PropId::kPaddingRight, YGEdgeRight},
        {PropId::kPaddingBottom, YGEdgeBottom},
    },
};

constexpr std::array<EdgeProp, 5> kMargins{
    {
        {PropId::kMargin, YGEdgeAll},
        {PropId::kMarginLeft, YGEdgeLeft},
        {PropId::kMarginTop, YGEdgeTop},
        {PropId::kMarginRight, YGEdgeRight},
        {PropId::kMarginBottom, YGEdgeBottom},
    },
};

constexpr std::array<EdgeProp, 4> kInsets{
    {
        {PropId::kLeft, YGEdgeLeft},
        {PropId::kTop, YGEdgeTop},
        {PropId::kRight, YGEdgeRight},
        {PropId::kBottom, YGEdgeBottom},
    },
};

constexpr std::array<YGFlexDirection, 4> kDirections{
    YGFlexDirectionColumn,
    YGFlexDirectionRow,
    YGFlexDirectionColumnReverse,
    YGFlexDirectionRowReverse,
};

constexpr std::array<YGAlign, 5> kAlignItems{
    YGAlignStretch, YGAlignFlexStart, YGAlignCenter, YGAlignFlexEnd, YGAlignBaseline,
};

constexpr std::array<YGAlign, 6> kAlignSelf{
    YGAlignAuto, YGAlignStretch, YGAlignFlexStart, YGAlignCenter, YGAlignFlexEnd, YGAlignBaseline,
};

constexpr std::array<YGJustify, 6> kJustify{
    YGJustifyFlexStart,    YGJustifyCenter,      YGJustifyFlexEnd,
    YGJustifySpaceBetween, YGJustifySpaceAround, YGJustifySpaceEvenly,
};

constexpr std::array<YGPositionType, 2> kPositions{YGPositionTypeRelative, YGPositionTypeAbsolute};

static_assert(kDirections.size() == kFlexDirectionNames.size());

static_assert(kAlignItems.size() == kAlignItemsNames.size());

static_assert(kAlignSelf.size() == kAlignSelfNames.size());

static_assert(kJustify.size() == kJustifyContentNames.size());

static_assert(kPositions.size() == kPositionTypeNames.size());

/** Yoga packs a length by casting it to int, which is undefined for a float past the int range, so
 * a length is held to a size no layout can use anyway. NaN is Yoga's "undefined" and passes. */
constexpr float kMaxLength = 1.0e9F;

float yoga_length(float value) {
  return std::isnan(value) ? value : std::clamp(value, -kMaxLength, kMaxLength);
}

float value_or_undefined(const PropStore& props, PropId prop) {
  return props.has(prop) ? yoga_length(props.f32(prop)) : kUndefined;
}

void apply_size(YGNodeRef node, const PropStore& props, const SizeProp& size) {
  if (props.has(size.percent)) {
    size.set_percent(node, yoga_length(props.f32(size.percent)));
  } else if (props.has(size.points)) {
    size.set_points(node, yoga_length(props.f32(size.points)));
  } else {
    size.set_auto(node);
  }
}

void apply_edges(YGNodeRef node, const PropStore& props, std::span<const EdgeProp> edges,
                 void (*set)(YGNodeRef, YGEdge, float)) {
  for (const EdgeProp& edge : edges) set(node, edge.edge, value_or_undefined(props, edge.prop));
}

/** Writes every layout prop of an element into its Yoga node. Unset props reset to the default. */
void apply_style(YGNodeRef node, const PropStore& props) {
  for (const SizeProp& size : kSizes) apply_size(node, props, size);

  for (const LimitProp& limit : kLimits)
    limit.set_points(node, value_or_undefined(props, limit.prop));
  apply_edges(node, props, kPaddings, YGNodeStyleSetPadding);
  apply_edges(node, props, kMargins, YGNodeStyleSetMargin);
  apply_edges(node, props, kInsets, YGNodeStyleSetPosition);

  if (props.has(PropId::kFlexBasis)) {
    YGNodeStyleSetFlexBasis(node, yoga_length(props.f32(PropId::kFlexBasis)));
  } else {
    YGNodeStyleSetFlexBasisAuto(node);
  }

  YGNodeStyleSetFlexGrow(node, yoga_length(props.f32(PropId::kFlexGrow)));
  YGNodeStyleSetFlexShrink(node, yoga_length(props.f32(PropId::kFlexShrink)));
  YGNodeStyleSetGap(node, YGGutterAll, value_or_undefined(props, PropId::kGap));
  YGNodeStyleSetFlexDirection(node, nth(kDirections, props.u32(PropId::kFlexDirection)));
  YGNodeStyleSetAlignItems(node, nth(kAlignItems, props.u32(PropId::kAlignItems)));
  YGNodeStyleSetAlignSelf(node, nth(kAlignSelf, props.u32(PropId::kAlignSelf)));
  YGNodeStyleSetJustifyContent(node, nth(kJustify, props.u32(PropId::kJustifyContent)));
  // A planted bug (tear T2): an absolute node takes its place in the flow.
  const bool flows = planted::active(planted::kAbsoluteTakesFlow);

  YGNodeStyleSetPositionType(node, nth(kPositions, flows ? 0U : props.u32(PropId::kPositionType)));
}

constexpr float kPointsPerUnit = 1.0F / 64.0F;

/** The lines a text has in some room, and every room that gives it the same ones. */
struct TextFit {
  /** In 1/64 point: the widest line. Any room from there to the one the lines were broken to gives
   * the same ones. */
  std::int32_t least = 0;
  std::int32_t most = -1;
  std::uint32_t count = 0;
  text::LineOverhang over;
  bool has_rtl = false;

  // A line can be wider than its room, which is then the only one known to give it.
  bool serves(std::int32_t room) const { return room == most || (room >= least && room < most); }
  float widest() const { return static_cast<float>(least) * kPointsPerUnit; }
};

/** Yoga asks for two rooms at most in one pass over ordinary trees: the one on offer, and the one
 * it settled on. */
struct BrokenFits {
  std::array<TextFit, 2> fits;
  std::size_t next = 0;
};

/** What is known of a text element's lines since its text or style last changed. */
struct TextFits {
  bool valid = false;
  float line_height = 0;
  /** With room for every line: one for each paragraph. */
  TextFit whole;
  /** Only of a text that did not fit some room: most labels never need it. */
  std::unique_ptr<BrokenFits> broken;
};

}  // namespace

struct Layout::Impl {
  /** One element's Yoga node. Held by pointer, because Yoga keeps the pointer as its context. */
  struct Entry {
    Impl* owner = nullptr;
    std::uint32_t index = 0;
    /** `TextPlace::lines` is for the width that the element's rect has. */
    bool placed = false;
    std::unique_ptr<YGNode, YogaNodeDeleter> node;
    /** Of a text element only. */
    std::unique_ptr<TextFits> fits;
  };

  std::unique_ptr<YGConfig, YogaConfigDeleter> config{YGConfigNew()};
  std::vector<std::unique_ptr<Entry>> entries;
  const Tree* tree = nullptr;
  text::FontEngine* font = nullptr;
  /** The text of an element with several text nodes, reused. */
  std::string scratch;
  LayoutStats stats;

  Impl() {
    YGConfigSetPointScaleFactor(config.get(), 0.0F);
    // Without this Yoga keeps the flex basis it worked out in an earlier layout.
    YGConfigSetExperimentalFeatureEnabled(config.get(), YGExperimentalFeatureWebFlexBasis, true);
  }

  static YGSize measure_text(YGNodeConstRef node, float width, YGMeasureMode width_mode,
                             float height, YGMeasureMode height_mode);

  Entry& entry(std::uint32_t index);
  const TextFit& fit_in(const Entry& target, std::int32_t room);
  TextFit break_lines(const Entry& target, std::int32_t room);
  void place_lines(Tree& target, Entry& placed);
  void sync_styles(const std::vector<std::uint32_t>& targets);
  void sync_children(std::uint32_t index);
  void write_back(Tree& target, std::uint32_t index);
};

/** Pure: the same text, style, width and mode give the same size, whatever was asked before. Yoga's
 * exact cache (D-67) depends on it. */
YGSize Layout::Impl::measure_text(YGNodeConstRef node, float width, YGMeasureMode width_mode,
                                  float /*height*/, YGMeasureMode /*height_mode*/) {
  // SAFETY: the context is the Entry that owns this node, set when the entry was made and alive as
  // long as the node is.
  const auto* entry = static_cast<const Entry*>(YGNodeGetContext(node));
  const PropStore& props = entry->owner->tree->node(entry->index)->props;

  // One size for every width is what the mark of a text that does not wrap promises.
  const bool bounded = width_mode != YGMeasureModeUndefined && !std::isnan(width) &&
                       props.u32(PropId::kTextWrap) == 0;

  ++entry->owner->stats.measures;

  const TextFit& fit = entry->owner->fit_in(*entry, bounded ? room_units(width) : text::kNoWidth);

  const float offered = std::max(width, 0.0F);

  YGSize size{
      .width = fit.widest(),
      .height = static_cast<float>(fit.count) * entry->fits->line_height,
  };

  if (!bounded) return size;
  size.width = width_mode == YGMeasureModeExactly ? offered : std::min(size.width, offered);

  return size;
}

Layout::Impl::Entry& Layout::Impl::entry(std::uint32_t index) {
  if (index >= entries.size()) entries.resize(static_cast<std::size_t>(index) + 1);

  if (!nth(entries, index)) {
    auto made = std::make_unique<Entry>();

    made->owner = this;
    made->index = index;
    made->node.reset(YGNodeNewWithConfig(config.get()));
    YGNodeSetContext(made->node.get(), made.get());

    if (tree->node(index)->type == ElementType::kText) {
      made->fits = std::make_unique<TextFits>();
      YGNodeSetMeasureFunc(made->node.get(), &Impl::measure_text);
      YGNodeSetNodeType(made->node.get(), YGNodeTypeText);
    }

    nth(entries, index) = std::move(made);
  }

  return *nth(entries, index);
}

TextFit Layout::Impl::break_lines(const Entry& target, std::int32_t room) {
  const Node& element = *tree->node(target.index);
  std::string_view content;

  if (element.children.size() == 1) {
    content = tree->node(element.children.front())->text;
  } else {
    scratch.clear();

    for (const std::uint32_t child : element.children) scratch += tree->node(child)->text;
    content = scratch;
  }

  const PropStore& props = element.props;
  const float line_height = target.fits->line_height;
  const bool whole = room == text::kNoWidth;
  text::LineSpec spec = text_lines(props, {.room_units = room, .fits = whole}, {}, line_height);

  // An ellipsis takes the place of text that is there without it, so it is paint's alone.
  spec.overflow = text::Overflow::kClip;
  const text::TextMeasure made = font->measure_lines(content, text_style(props, 1), spec);

  return {
      .least = made.widest_units,
      .most = room,
      .count = made.lines,
      .over = made.overhang,
      .has_rtl = made.has_rtl,
  };
}

const TextFit& Layout::Impl::fit_in(const Entry& target, std::int32_t room) {
  TextFits& fits = *target.fits;

  if (!fits.valid) {
    fits.valid = true;
    fits.line_height = text_line_height(tree->node(target.index)->props, *font, 1);

    if (fits.broken != nullptr) *fits.broken = {};
    fits.whole = break_lines(target, text::kNoWidth);
  }

  if (fits.whole.serves(room)) return fits.whole;

  // PERF: one allocation for a text whose lines depend on its room, when they first do.
  if (fits.broken == nullptr) fits.broken = std::make_unique<BrokenFits>();
  BrokenFits& broken = *fits.broken;

  for (const TextFit& fit : broken.fits) {
    if (fit.serves(room)) return fit;
  }

  TextFit& oldest = nth(broken.fits, broken.next);

  broken.next = (broken.next + 1) % broken.fits.size();
  oldest = break_lines(target, room);

  return oldest;
}

void Layout::Impl::place_lines(Tree& target, Entry& placed) {
  const YGNodeConstRef node = placed.node.get();
  const float left = YGNodeLayoutGetPadding(node, YGEdgeLeft);
  const float right = YGNodeLayoutGetPadding(node, YGEdgeRight);
  const float width = std::max(YGNodeLayoutGetWidth(node) - left - right, 0.0F);
  const std::int32_t room = room_units(width);
  const bool wraps = target.node(placed.index)->props.u32(PropId::kTextWrap) == 0;
  const TextFit& fit = fit_in(placed, wraps ? room : text::kNoWidth);

  placed.placed = true;
  target.set_text_lines(placed.index, {
                                          .left = left,
                                          .top = YGNodeLayoutGetPadding(node, YGEdgeTop),
                                          .width = width,
                                          .room_units = room,
                                          .fits = fit.most == text::kNoWidth && room >= fit.least,
                                          .count = fit.count,
                                          .widest = fit.widest(),
                                          .line_height = placed.fits->line_height,
                                          .over_left = static_cast<float>(fit.over.left),
                                          .over_up = static_cast<float>(fit.over.up),
                                          .over_right = static_cast<float>(fit.over.right),
                                          .over_down = static_cast<float>(fit.over.down),
                                          .has_rtl = fit.has_rtl,
                                      });
}

void Layout::Impl::sync_styles(const std::vector<std::uint32_t>& targets) {
  for (const std::uint32_t index : targets) {
    Entry& target = entry(index);
    const Node& element = *tree->node(index);

    apply_style(target.node.get(), element.props);

    if (element.type != ElementType::kText) continue;

    // The size of a text that wraps depends on the width, and Yoga has to ask for each (D-67).
    YGNodeSetHasFixedMeasure(target.node.get(), element.props.u32(PropId::kTextWrap) != 0 ||
                                                    planted::active(planted::kFixedMeasureOnWrap));
    target.fits->valid = false;
    target.placed = false;
    YGNodeMarkDirty(target.node.get());
  }
}

void Layout::Impl::sync_children(std::uint32_t index) {
  const Node& parent = *tree->node(index);

  if (parent.type == ElementType::kText) return;
  YGNodeRef parent_node = entry(index).node.get();

  YGNodeRemoveAllChildren(parent_node);
  std::size_t position = 0;

  for (const std::uint32_t child : parent.children) {
    YGNodeRef moved = entry(child).node.get();

    if (YGNodeRef previous = YGNodeGetParent(moved)) YGNodeRemoveChild(previous, moved);
    YGNodeInsertChild(parent_node, moved, position++);
  }
}

namespace {

/** Where Yoga put an element, which the planted bugs of tear change. */
Rect rect_from(YGNodeConstRef node, const Node& element) {
  Rect rect{
      .x = YGNodeLayoutGetLeft(node),
      .y = YGNodeLayoutGetTop(node),
      .width = YGNodeLayoutGetWidth(node),
      .height = YGNodeLayoutGetHeight(node),
  };

  if (planted::active(planted::kLayoutNegativeTextHeight) && element.type == ElementType::kText &&
      rect.height > 0) {
    rect.height = -rect.height;
  }

  // A planted bug (tear T2): a node that is not fully opaque is moved by a point.
  if (planted::active(planted::kOpacityMovesLayout) && element.props.has(PropId::kOpacity) &&
      element.props.f32(PropId::kOpacity) < 1.0F) {
    rect.x += 1.0F;
  }

  return rect;
}

}  // namespace

void Layout::Impl::write_back(Tree& target, std::uint32_t index) {
  Entry& written = entry(index);
  const float width_before = target.node(index)->rect.width;
  const Rect rect = rect_from(written.node.get(), *target.node(index));

  target.set_rect(index, rect);

  if (target.node(index)->type == ElementType::kText) {
    // A change of padding, text or style takes `placed` away first, in sync_styles. Most texts keep
    // their width when the window does not, and are left alone.
    if (!written.placed || rect.width != width_before) place_lines(target, written);

    return;
  }

  for (const std::uint32_t child : target.node(index)->children) write_back(target, child);
}

Layout::Layout() : impl_(std::make_unique<Impl>()) {}

Layout::~Layout() = default;

const LayoutStats& Layout::stats() const { return impl_->stats; }

namespace {

/** The slots whose Yoga node must be rebuilt: dirty ones, with a text node's change given to the
 * text element that owns it. */
std::vector<std::uint32_t> rebuild_targets(const Tree& tree) {
  std::vector<std::uint32_t> targets;

  for (const std::uint32_t index : tree.dirty()) {
    const Node* dirty = tree.node(index);

    if (dirty == nullptr) continue;
    const std::uint32_t target = dirty->is_text_node ? dirty->parent : index;

    if (target != 0) targets.push_back(target);
  }

  std::ranges::sort(targets);
  targets.erase(std::ranges::unique(targets).begin(), targets.end());

  return targets;
}

}  // namespace

void Layout::compute(Tree& tree, text::FontEngine& font, float width, float height) {
  const Rect viewport{.x = 0, .y = 0, .width = width, .height = height};

  if (!tree.layout_pending() && tree.viewport().width == width &&
      tree.viewport().height == height) {
    return;
  }

  Impl& impl = *impl_;

  impl.tree = &tree;
  impl.font = &font;

  for (const std::uint32_t index : tree.freed()) {
    if (index >= impl.entries.size()) continue;

    // Freeing a Yoga node takes it out of its owner without marking the owner dirty, so a node that
    // is destroyed while it is still linked (the reconciler's DESTROY of a child) would leave its
    // parent with the old size.
    if (const Impl::Entry* freed = nth(impl.entries, index).get(); freed != nullptr) {
      if (YGNodeRef owner = YGNodeGetParent(freed->node.get())) {
        YGNodeRemoveChild(owner, freed->node.get());
      }
    }

    nth(impl.entries, index).reset();
  }

  const std::vector<std::uint32_t> targets = rebuild_targets(tree);

  impl.sync_styles(targets);

  for (const std::uint32_t index : targets) impl.sync_children(index);
  YGNodeRef root = impl.entry(Tree::root_index()).node.get();

  YGNodeStyleSetWidth(root, width);
  YGNodeStyleSetHeight(root, height);
  ++impl.stats.passes;
  YGNodeCalculateLayout(root, width, height, YGDirectionLTR);
  impl.write_back(tree, Tree::root_index());
  tree.set_viewport(viewport);
  tree.clear_dirty();
}

}  // namespace scx::tree
