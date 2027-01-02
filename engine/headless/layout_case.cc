#include "layout_case.h"

#include <yoga/node/Node.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <limits>
#include <type_traits>
#include <utility>
#include <vector>

#include "fuzz_rng.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"

namespace scx::fuzz {

namespace {

constexpr float kUnset = std::numeric_limits<float>::quiet_NaN();
constexpr float kWidth = 420;
constexpr float kHeight = 400;

/** The styles that change, each the place of its value in a Style and of its call in kSetters. */
enum class Slot : std::uint8_t {
  kWidth,
  kHeight,
  kMinWidth,
  kMaxWidth,
  kMinHeight,
  kMaxHeight,
  kGrow,
  kShrink,
  kBasis,
  kGap,
  kPadding,
  kMargin,
  kDirection,
  kAlignItems,
  kAlignSelf,
  kJustify,
  kPosition,
  kLeft,
  kTop,
  kRight,
  kBottom,
};

constexpr std::size_t kSlotCount = static_cast<std::size_t>(Slot::kBottom) + 1;

using Setter = void (*)(YGNodeRef, float);

template <YGEdge Edge>
void set_inset(YGNodeRef node, float value) {
  YGNodeStyleSetPosition(node, Edge, value);
}

constexpr std::array<Setter, kSlotCount> kSetters{
    YGNodeStyleSetWidth,
    YGNodeStyleSetHeight,
    YGNodeStyleSetMinWidth,
    YGNodeStyleSetMaxWidth,
    YGNodeStyleSetMinHeight,
    YGNodeStyleSetMaxHeight,
    YGNodeStyleSetFlexGrow,
    YGNodeStyleSetFlexShrink,
    YGNodeStyleSetFlexBasis,
    [](YGNodeRef node, float value) { YGNodeStyleSetGap(node, YGGutterAll, value); },
    [](YGNodeRef node, float value) { YGNodeStyleSetPadding(node, YGEdgeAll, value); },
    [](YGNodeRef node, float value) { YGNodeStyleSetMargin(node, YGEdgeAll, value); },
    [](YGNodeRef node, float value) {
      YGNodeStyleSetFlexDirection(node, static_cast<YGFlexDirection>(value));
    },
    [](YGNodeRef node, float value) {
      YGNodeStyleSetAlignItems(node, static_cast<YGAlign>(value));
    },
    [](YGNodeRef node, float value) { YGNodeStyleSetAlignSelf(node, static_cast<YGAlign>(value)); },
    [](YGNodeRef node, float value) {
      YGNodeStyleSetJustifyContent(node, static_cast<YGJustify>(value));
    },
    [](YGNodeRef node, float value) {
      YGNodeStyleSetPositionType(node, static_cast<YGPositionType>(value));
    },
    set_inset<YGEdgeLeft>,
    set_inset<YGEdgeTop>,
    set_inset<YGEdgeRight>,
    set_inset<YGEdgeBottom>,
};

struct Style {
  std::array<float, kSlotCount> values{};
  bool width_is_percent = false;
  bool height_is_percent = false;
  /** Texts only: the height depends on the width. */
  bool wraps = false;

  Style() {
    values.fill(kUnset);
    set(Slot::kDirection, YGFlexDirectionColumn);
    set(Slot::kAlignItems, YGAlignStretch);
    set(Slot::kAlignSelf, YGAlignAuto);
    set(Slot::kJustify, YGJustifyFlexStart);
    set(Slot::kPosition, YGPositionTypeRelative);
  }

  void set(Slot slot, float value) { nth(values, static_cast<std::size_t>(slot)) = value; }

  /** A Yoga enumerator, kept as the number its setter casts back. */
  template <typename Choice>
    requires std::is_enum_v<Choice>
  void set(Slot slot, Choice choice) {
    set(slot, static_cast<float>(choice));
  }

  float get(Slot slot) const { return nth(values, static_cast<std::size_t>(slot)); }
};

struct Spec {
  Style style;
  bool is_text = false;
  std::vector<std::uint32_t> children;
};

struct Edit {
  std::uint32_t node = 0;
  Style style;
};

struct Case {
  std::vector<Spec> nodes;
  std::vector<Edit> edits;
};

template <typename Value, std::size_t Count>
const Value& pick(Rng& rng, const std::array<Value, Count>& from) {
  return nth(from, rng.below(static_cast<std::uint32_t>(Count)));
}

float whole(Rng& rng, std::uint32_t count) { return static_cast<float>(rng.below(count)); }

/** A length up to 200. Half of the tiny ones are a few times 0.00003 off, less than the 0.0001 that
 * unpatched Yoga takes as equal. */
float length(Rng& rng, bool tiny) {
  float value = whole(rng, 200);

  if (tiny && rng.one_in(2)) value += (whole(rng, 9) - 4) * 0.00003F;

  if (rng.one_in(4)) value += 0.37F;

  return std::max(value, 0.0F);
}

float maybe_length(Rng& rng) { return rng.one_in(2) ? length(rng, false) : kUnset; }

/** A size in points or percent, or none. */
float size(Rng& rng, bool& is_percent) {
  is_percent = rng.one_in(2);

  if (is_percent) return whole(rng, 120);

  return rng.one_in(3) ? kUnset : length(rng, true);
}

/** A maximum: any, also one below the minimum, or one a hair above it. */
float maximum(Rng& rng, float minimum) {
  const float value = maybe_length(rng);

  return rng.one_in(2) && !std::isnan(minimum) ? minimum + 0.00005F : value;
}

float factor(Rng& rng) {
  constexpr std::array<float, 7> kFactors{0, 1, 2, 0.5F, 0.00005F, 0.00009F, 0.0002F};

  return pick(rng, kFactors);
}

using Change = void (*)(Rng&, Style&);

constexpr std::array<Change, 15> kChanges{
    [](Rng& rng, Style& style) { style.set(Slot::kWidth, size(rng, style.width_is_percent)); },
    [](Rng& rng, Style& style) { style.set(Slot::kHeight, size(rng, style.height_is_percent)); },
    [](Rng& rng, Style& style) { style.set(Slot::kMinWidth, maybe_length(rng)); },
    [](Rng& rng, Style& style) {
      style.set(Slot::kMaxWidth, maximum(rng, style.get(Slot::kMinWidth)));
    },
    [](Rng& rng, Style& style) { style.set(Slot::kMinHeight, maybe_length(rng)); },
    [](Rng& rng, Style& style) {
      style.set(Slot::kMaxHeight, maximum(rng, style.get(Slot::kMinHeight)));
    },
    [](Rng& rng, Style& style) { style.set(Slot::kGrow, factor(rng)); },
    [](Rng& rng, Style& style) { style.set(Slot::kShrink, factor(rng)); },
    [](Rng& rng, Style& style) { style.set(Slot::kBasis, maybe_length(rng)); },
    [](Rng& rng, Style& style) { style.set(Slot::kGap, whole(rng, 12)); },
    [](Rng& rng, Style& style) { style.set(Slot::kPadding, length(rng, true) / 10); },
    [](Rng& rng, Style& style) { style.set(Slot::kMargin, whole(rng, 20) - 5); },
    [](Rng& rng, Style& style) { style.set(Slot::kDirection, whole(rng, 4)); },
    [](Rng& rng, Style& style) {
      style.set(Slot::kAlignItems, 1 + whole(rng, 5));
      style.set(Slot::kAlignSelf, whole(rng, 6));
    },
    [](Rng& rng, Style& style) {
      style.set(Slot::kJustify, whole(rng, 6));
      style.set(Slot::kPosition, rng.one_in(2) ? YGPositionTypeAbsolute : YGPositionTypeRelative);

      for (const Slot slot : {Slot::kLeft, Slot::kTop, Slot::kRight, Slot::kBottom}) {
        style.set(slot, rng.one_in(2) ? whole(rng, 60) : kUnset);
      }
    },
};

void change(Rng& rng, Style& style) {
  const Change make = pick(rng, kChanges);

  make(rng, style);
}

void add_child(Case& made, std::uint32_t parent, Spec child) {
  nth(made.nodes, parent).children.push_back(static_cast<std::uint32_t>(made.nodes.size()));
  made.nodes.push_back(std::move(child));
}

/** Up to nine nodes, each under a random box. */
void add_nodes(Rng& rng, Case& made) {
  std::vector<std::uint32_t> boxes{0};

  for (std::uint32_t left = rng.between(1, 8); left > 0; --left) {
    const std::uint32_t parent = nth(boxes, rng.below(static_cast<std::uint32_t>(boxes.size())));
    const bool is_text = rng.one_in(4);

    if (!is_text) boxes.push_back(static_cast<std::uint32_t>(made.nodes.size()));
    add_child(made, parent, {.style = {}, .is_text = is_text, .children = {}});
  }
}

/** Boxes that grow, each in the one before, with a text next to it. Yoga visits one twice as often
 * as the box around it; at this depth hundreds of visits pass LayoutResults::MaxVisits per tree. */
void add_nested_nodes(Case& made) {
  std::uint32_t parent = 0;

  for (std::uint32_t depth = 0; depth < 15; ++depth) {
    add_child(made, parent, {.style = {}, .is_text = true, .children = {}});
    Spec box;

    box.style.set(Slot::kGrow, 1);
    box.style.set(Slot::kDirection, depth % 2 == 0 ? YGFlexDirectionRow : YGFlexDirectionColumn);
    const auto index = static_cast<std::uint32_t>(made.nodes.size());

    add_child(made, parent, std::move(box));
    parent = index;
  }
}

/** The kind an edited text gets: in a mixed tree half of the edits change it. */
bool next_kind(Rng& rng, TextKind kind, bool wraps) {
  return kind == TextKind::kMixed && rng.one_in(2) ? !wraps : wraps;
}

void add_edits(Rng& rng, const LayoutOptions& options, Case& made) {
  std::vector<Style> now;

  now.reserve(made.nodes.size());

  for (const Spec& node : made.nodes) now.push_back(node.style);

  for (std::uint32_t left = rng.between(1, 5); left > 0; --left) {
    const std::uint32_t node = rng.below(static_cast<std::uint32_t>(now.size()));
    Style& style = nth(now, node);

    change(rng, style);
    style.wraps = next_kind(rng, options.text, style.wraps);
    made.edits.push_back({.node = node, .style = style});
  }
}

Case make_case(Rng& rng, const LayoutOptions& options) {
  Case made;

  made.nodes.emplace_back();

  if (options.deep) {
    add_nested_nodes(made);
  } else {
    add_nodes(rng, made);
  }

  for (Spec& node : made.nodes) {
    // A deep tree keeps most of its boxes growing in flow, or it is not visited often.
    for (std::uint32_t left = rng.below(options.deep ? 2 : 6); left > 0; --left) {
      change(rng, node.style);
    }

    node.style.wraps =
        options.text == TextKind::kWrap || (options.text == TextKind::kMixed && rng.one_in(2));
  }

  nth(made.nodes, 0).style.set(Slot::kPosition, YGPositionTypeRelative);
  add_edits(rng, options, made);

  return made;
}

YGSize measure_fixed(YGNodeConstRef /*node*/, float /*width*/, YGMeasureMode /*width_mode*/,
                     float /*height*/, YGMeasureMode /*height_mode*/) {
  return {.width = 23.456F, .height = 17.1F};
}

/** Seven words that wrap at the width, never narrower than a word. */
YGSize measure_wrapping(YGNodeConstRef /*node*/, float width, YGMeasureMode width_mode,
                        float /*height*/, YGMeasureMode /*height_mode*/) {
  constexpr float kWord = 21.3F;
  constexpr float kWords = 7;

  const float fit = width_mode == YGMeasureModeUndefined
                        ? kWords
                        : std::clamp(std::floor(width / kWord), 1.0F, kWords);

  return {.width = kWord * fit, .height = 17.1F * std::ceil(kWords / fit)};
}

using Rect = std::array<float, 4>;

bool is_same(const Rect& a, const Rect& b) {
  return std::ranges::equal(a, b, [](float left, float right) {
    return left == right || (std::isnan(left) && std::isnan(right));
  });
}

std::string text_of(const Rect& rect) {
  std::string out;

  for (const float value : rect) out += (out.empty() ? "" : ", ") + std::to_string(value);

  return "(" + out + ")";
}

/** The Yoga nodes of a case. */
class LiveTree {
 public:
  LiveTree(const std::vector<Spec>& specs, YGConfigConstRef config) {
    for (const Spec& spec : specs) {
      nodes_.emplace_back(YGNodeNewWithConfig(config));

      if (spec.is_text) YGNodeSetMeasureFunc(nodes_.back().get(), measure_fixed);
      apply(static_cast<std::uint32_t>(nodes_.size() - 1), spec.style);
    }

    for (std::uint32_t index = 0; index < specs.size(); ++index) link(index, nth(specs, index));
  }

  void apply(std::uint32_t index, const Style& style) {
    YGNodeRef node = nth(nodes_, index).get();

    for (std::size_t slot = 0; slot < kSlotCount; ++slot) {
      nth(kSetters, slot)(node, nth(style.values, slot));
    }

    if (style.width_is_percent) YGNodeStyleSetWidthPercent(node, style.get(Slot::kWidth));

    if (style.height_is_percent) YGNodeStyleSetHeightPercent(node, style.get(Slot::kHeight));

    if (!YGNodeHasMeasureFunc(node)) return;
    // The mark says what the function does, and Yoga drops the node's results when it changes.
    YGNodeSetMeasureFunc(node, style.wraps ? measure_wrapping : measure_fixed);
    YGNodeSetHasFixedMeasure(node, !style.wraps || planted::active(planted::kFixedMeasureOnWrap));
  }

  /** Links the node's children again, which makes Yoga forget them; a text is marked dirty. */
  void link(std::uint32_t index, const Spec& spec) {
    YGNodeRef node = nth(nodes_, index).get();

    if (spec.is_text) {
      YGNodeMarkDirty(node);

      return;
    }

    YGNodeRemoveAllChildren(node);

    for (const std::uint32_t child : spec.children) {
      YGNodeInsertChild(node, nth(nodes_, child).get(), YGNodeGetChildCount(node));
    }
  }

  void lay_out(float width, float height) {
    YGNodeRef root = nodes_.front().get();

    YGNodeStyleSetWidth(root, width);
    YGNodeStyleSetHeight(root, height);
    YGNodeCalculateLayout(root, width, height, YGDirectionLTR);
  }

  std::size_t most_visits() const {
    std::size_t most = 0;

    for (const auto& node : nodes_) {
      most = std::max(most, facebook::yoga::resolveRef(node.get())->getLayout().visits.size());
    }

    return most;
  }

  Rect rect(std::size_t index) const {
    YGNodeConstRef node = nth(nodes_, index).get();

    return {
        YGNodeLayoutGetLeft(node),
        YGNodeLayoutGetTop(node),
        YGNodeLayoutGetWidth(node),
        YGNodeLayoutGetHeight(node),
    };
  }

 private:
  struct NodeDeleter {
    void operator()(YGNodeRef node) const { YGNodeFree(node); }
  };

  std::vector<std::unique_ptr<YGNode, NodeDeleter>> nodes_;
};

struct Window {
  float width = kWidth;
  float height = kHeight;
};

/** Resizes the edited tree one to four times; the last size is also that of the fresh tree. */
Window resize(Rng& rng, LiveTree& tree) {
  constexpr std::array<Window, 4> kSizes{
      Window{.width = 421.5F, .height = 400},
      Window{.width = 420, .height = 233},
      Window{.width = 420.00005F, .height = 400.00005F},
      Window{.width = 97, .height = 1000},
  };

  Window size;

  for (std::uint32_t left = rng.between(1, 4); left > 0; --left) {
    size = pick(rng, kSizes);
    tree.lay_out(size.width, size.height);
  }

  return size;
}

}  // namespace

LayoutFuzzer::LayoutFuzzer(const LayoutOptions& options)
    : options_(options), config_(YGConfigNew()) {
  // As engine/tree sets them (layout.cc).
  YGConfigSetPointScaleFactor(config_.get(), 0.0F);
  YGConfigSetExperimentalFeatureEnabled(config_.get(), YGExperimentalFeatureWebFlexBasis, true);
}

std::string LayoutFuzzer::run(std::uint64_t index) {
  Rng rng(mix(options_.seed, index));
  Case made = make_case(rng, options_);
  LiveTree edited(made.nodes, config_.get());

  edited.lay_out(kWidth, kHeight);

  for (const Edit& edit : made.edits) {
    Spec& spec = nth(made.nodes, edit.node);

    spec.style = edit.style;
    edited.apply(edit.node, edit.style);

    if (options_.relink) edited.link(edit.node, spec);
    edited.lay_out(kWidth, kHeight);
  }

  const Window size = options_.relink ? resize(rng, edited) : Window{};
  LiveTree fresh(made.nodes, config_.get());

  fresh.lay_out(size.width, size.height);
  most_visits_ = std::max({most_visits_, edited.most_visits(), fresh.most_visits()});
  std::string difference;

  for (std::size_t node = 0; node < made.nodes.size(); ++node) {
    const Rect wanted = fresh.rect(node);

    for (const float value : wanted) fresh_.add(std::bit_cast<std::uint32_t>(value));

    if (difference.empty() && !is_same(edited.rect(node), wanted)) {
      difference = "node " + std::to_string(node) + " is " + text_of(edited.rect(node)) +
                   " after the edits and " + text_of(wanted) + " in a fresh tree";
    }
  }

  return difference;
}

}  // namespace scx::fuzz
