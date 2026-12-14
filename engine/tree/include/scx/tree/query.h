#pragma once

#include <cstdint>
#include <optional>
#include <string_view>

#include "scx/core/geometry.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/node_id.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** A node found by its key, with where it is in the window. */
struct Found {
  std::uint32_t index = 0;
  NodeId id = 0;
  /** The node's box through every transform above it and its own, in window logical points. */
  Rect window_rect;
};

/**
 * The first node, in document order, whose `key` prop is `key`. Reads the tree and the live
 * slots only (D-23). Run layout first, or every rect is zero.
 */
std::optional<Found> find_by_key(const Tree& tree, const LiveSlots& live, std::string_view key);

}  // namespace scx::tree
