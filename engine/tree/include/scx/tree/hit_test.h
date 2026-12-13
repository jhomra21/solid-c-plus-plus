#pragma once

#include <cstdint>
#include <optional>

#include "scx/tree/live_slots.h"
#include "scx/tree/node_id.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** The node a point is on: its slot and its id as the slot holds it now. */
struct HitResult {
  std::uint32_t index = 0;
  NodeId id = 0;
};

/**
 * The topmost node, in paint order, whose transformed box contains the point (window logical
 * points) and that is inside the box of every ancestor with `clip`. It reads the tree and the live
 * slots and nothing else: no layout, no font, no GPU (D-23). Boxes are half-open (left <= x <
 * right, top <= y < bottom), rounded corners and opacity are ignored, the window root is never a
 * hit, and a node with a scale of 0 and everything under it can not be hit. A point that is not
 * finite hits nothing.
 */
std::optional<HitResult> hit_test(const Tree& tree, const LiveSlots& live, float x, float y);

}  // namespace scx::tree
