#include "scx/tree/pointer_router.h"

namespace scx::tree {

namespace {

/** The id of the nearest node from `index` up (itself included) that listens to `bit`, or 0. */
NodeId listener_for(const Tree& tree, std::uint32_t index, std::uint32_t bit) {
  while (index != 0) {
    const Node* node = tree.node(index);

    if (node == nullptr) return 0;

    if ((node->listen_mask & bit) != 0) return tree.id_of(index);
    index = node->parent;
  }

  return 0;
}

}  // namespace

Routed PointerRouter::route(const Tree& tree, const LiveSlots& live, const PointerInput& input,
                            EventBuffer& events) {
  Routed routed;

  if (input.kind == PointerInput::Kind::kCancel) {
    press_target_ = 0;

    return routed;
  }

  routed.hit = hit_test(tree, live, input.x, input.y);
  const std::uint32_t at = routed.hit ? routed.hit->index : 0;
  const bool down = input.kind == PointerInput::Kind::kDown;
  const std::uint32_t bit = down ? kEventPointerDown : kEventPointerUp;

  const auto emit = [&](std::uint32_t kind, NodeId id) {
    if (events.push(
            {.kind = kind, .id = id, .x = input.x, .y = input.y, .time_ms = input.time_ms})) {
      ++routed.records;
    }
  };

  if (const NodeId id = listener_for(tree, at, bit); id != 0) emit(bit, id);
  const NodeId presser = listener_for(tree, at, kEventPress);

  if (down) {
    press_target_ = presser;
  } else {
    if (presser != 0 && presser == press_target_) emit(kEventPress, presser);
    press_target_ = 0;
  }

  return routed;
}

}  // namespace scx::tree
