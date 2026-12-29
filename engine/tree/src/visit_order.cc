#include "visit_order.h"

#include <cstddef>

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

}  // namespace

bool may_depend_on_visits(YGNodeConstRef node) { return has_flex_basis(node); }

void forget_visits(YGNodeRef node, bool& basis_varied) {
  const bool varies = can_basis_vary(node);

  // The caches above the node also hold what the layout before this one made of its basis.
  if (varies || basis_varied) mark_changed(node);
  basis_varied = varies;
}

}  // namespace scx::tree
