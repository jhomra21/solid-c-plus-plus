#include "scx/tree/node_id.h"

namespace scx::tree {

NodeId IdAllocator::allocate() {
  if (!free_.empty()) {
    const NodeId id = free_.back();

    free_.pop_back();

    return id;
  }

  if (next_index_ > kIndexMask) return 0;

  return make_id(next_index_++, 0);
}

void IdAllocator::give_back(NodeId id) {
  if (id_index(id) >= 2) free_.push_back(id);
}

void IdAllocator::release(NodeId id) {
  if (id_index(id) < 2) return;
  free_.push_back(make_id(id_index(id), id_generation(id) + 1));
}

}  // namespace scx::tree
