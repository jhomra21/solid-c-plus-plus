#pragma once

#include <yoga/Yoga.h>

namespace scx::tree {

/** Yoga visits a node several times in one layout, and for a few styles a later visit reads what an
 * earlier one left on the node or below it. In a new tree that is always this layout's own work. In
 * a tree that was laid out before it can be an older layout's, or be missing because a cached
 * measurement was used, and then the result is not that of a new tree. These functions make Yoga
 * work out the nodes with such styles again, and nothing else. */

/** Whether the node's own style is one of them: a flex basis, baseline alignment, or a measured
 * node whose maximum size is below its minimum. */
bool may_depend_on_visits(YGNodeConstRef node);

/** Makes Yoga forget what earlier layouts left for a node that may depend on visits. Call it for
 * every such node before each layout, with the same `basis_varied` each time, false at first.
 * Yoga's WebFlexBasis has to be on: without it a flex basis is kept from one layout to the next. */
void forget_visits(YGNodeRef node, bool& basis_varied);

}  // namespace scx::tree
