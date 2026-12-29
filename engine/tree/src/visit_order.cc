#include "visit_order.h"

#include <cstddef>
#include <vector>

namespace scx::tree {

namespace {

bool has_flex_basis(YGNodeConstRef node) {
  const YGUnit unit = YGNodeStyleGetFlexBasis(node).unit;

  return unit != YGUnitAuto && unit != YGUnitUndefined;
}

bool is_in_flow(YGNodeConstRef node) {
  return YGNodeStyleGetPositionType(node) != YGPositionTypeAbsolute;
}

bool is_definite(YGValue size) { return size.unit == YGUnitPoint || size.unit == YGUnitPercent; }

/** Whether Yoga may ask what is around the node for its size with no width or no height given.
 * Every box passes a size on from the window down, except an absolute one with no size of its own.
 */
bool is_in_open_box(YGNodeRef node) {
  for (YGNodeRef above = YGNodeGetParent(node); above != nullptr; above = YGNodeGetParent(above)) {
    if (is_in_flow(above)) continue;

    return !is_definite(YGNodeStyleGetWidth(above)) || !is_definite(YGNodeStyleGetHeight(above));
  }

  return false;
}

/** Yoga gives such a child the basis 0 when the parent's size is exact, and its own otherwise. */
bool is_only_flexible_child(YGNodeRef node) {
  const auto is_flexible = [](YGNodeConstRef child) {
    return is_in_flow(child) &&
           (YGNodeStyleGetFlexGrow(child) != 0.0F || YGNodeStyleGetFlexShrink(child) != 0.0F);
  };

  YGNodeRef parent = YGNodeGetParent(node);

  if (parent == nullptr || !is_flexible(node)) return false;

  for (std::size_t i = 0; i < YGNodeGetChildCount(parent); ++i) {
    YGNodeConstRef child = YGNodeGetChild(parent, i);

    if (child != node && is_flexible(child)) return false;
  }

  return YGNodeStyleGetFlexGrow(node) != 0.0F && YGNodeStyleGetFlexShrink(node) != 0.0F;
}

/** Whether the visits of one layout can disagree on the node's basis. Yoga keeps the first one. */
bool can_basis_vary(YGNodeRef node) {
  return has_flex_basis(node) && (is_in_open_box(node) || is_only_flexible_child(node));
}

/** Yoga gives such a node its maximum or its minimum, depending on the size it is asked about, so
 * its cache can answer with the other one. An unset limit is NaN, and compares false. */
bool has_max_below_min(YGNodeConstRef node) {
  return YGNodeHasMeasureFunc(node) &&
         (YGNodeStyleGetMaxWidth(node).value < YGNodeStyleGetMinWidth(node).value ||
          YGNodeStyleGetMaxHeight(node).value < YGNodeStyleGetMinHeight(node).value);
}

bool is_row(YGNodeConstRef node) {
  const YGFlexDirection direction = YGNodeStyleGetFlexDirection(node);

  return direction == YGFlexDirectionRow || direction == YGFlexDirectionRowReverse;
}

bool is_baseline_aligned(YGNodeConstRef parent, YGNodeConstRef child) {
  const YGAlign self = YGNodeStyleGetAlignSelf(child);

  return is_row(parent) &&
         (self == YGAlignAuto ? YGNodeStyleGetAlignItems(parent) : self) == YGAlignBaseline;
}

/** The child whose baseline is the node's own, as Yoga's calculateBaseline picks it. */
YGNodeRef baseline_child(YGNodeRef node) {
  YGNodeRef first = nullptr;

  for (std::size_t i = 0; i < YGNodeGetChildCount(node); ++i) {
    YGNodeRef child = YGNodeGetChild(node, i);

    if (!is_in_flow(child)) continue;

    if (is_baseline_aligned(node, child)) return child;

    if (first == nullptr) first = child;
  }

  return first;
}

/** Whether the row around the node has baselines to clear because of this node's own style. A row
 * that aligns all of its items this way is cleared by its own call. */
bool is_first_to_align_itself(YGNodeRef node) {
  YGNodeRef parent = YGNodeGetParent(node);

  return parent != nullptr && YGNodeStyleGetAlignSelf(node) == YGAlignBaseline &&
         YGNodeStyleGetAlignItems(parent) != YGAlignBaseline && is_row(parent) &&
         baseline_child(parent) == node;
}

/** Marks the node and everything above it as changed. Yoga's own call for this takes only measured
 * nodes; for the others a style has to change, and Yoga reads this one only for scrolling. */
void mark_changed(YGNodeRef node) {
  if (YGNodeHasMeasureFunc(node)) {
    YGNodeMarkDirty(node);

    return;
  }

  const YGOverflow overflow = YGNodeStyleGetOverflow(node);

  YGNodeStyleSetOverflow(node, overflow == YGOverflowHidden ? YGOverflowVisible : YGOverflowHidden);
  YGNodeStyleSetOverflow(node, overflow);
}

/** Clears the layout of every child: Yoga does that when a child leaves its parent. */
void clear_children(YGNodeRef node) {
  std::vector<YGNodeRef> children;

  children.reserve(YGNodeGetChildCount(node));

  for (std::size_t i = 0; i < YGNodeGetChildCount(node); ++i) {
    children.push_back(YGNodeGetChild(node, i));
  }

  YGNodeRemoveAllChildren(node);

  for (YGNodeRef child : children) YGNodeInsertChild(node, child, YGNodeGetChildCount(node));
}

/** A row takes its height from its items' baselines, which Yoga reads from the positions and sizes
 * below them, also before it has laid them out. */
void clear_baselines(YGNodeRef row) {
  for (std::size_t i = 0; i < YGNodeGetChildCount(row); ++i) {
    YGNodeRef item = YGNodeGetChild(row, i);

    if (!is_in_flow(item)) continue;

    for (YGNodeRef node = item; node != nullptr && YGNodeGetChildCount(node) > 0;
         node = baseline_child(node)) {
      clear_children(node);
    }
  }
}

}  // namespace

bool may_depend_on_visits(YGNodeConstRef node) {
  return has_flex_basis(node) || has_max_below_min(node) ||
         YGNodeStyleGetAlignItems(node) == YGAlignBaseline ||
         YGNodeStyleGetAlignSelf(node) == YGAlignBaseline;
}

void forget_visits(YGNodeRef node, bool& basis_varied) {
  const bool varies = can_basis_vary(node);

  // The caches above the node also hold what the layout before this one made of its basis.
  if (varies || basis_varied || has_max_below_min(node)) mark_changed(node);
  basis_varied = varies;

  if (is_row(node) && YGNodeStyleGetAlignItems(node) == YGAlignBaseline) clear_baselines(node);

  if (is_first_to_align_itself(node)) clear_baselines(YGNodeGetParent(node));
}

}  // namespace scx::tree
