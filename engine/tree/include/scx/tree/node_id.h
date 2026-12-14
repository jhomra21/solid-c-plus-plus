#pragma once

#include <cstdint>
#include <vector>

namespace scx::tree {

/**
 * A node id: a 24-bit slot index in the low bits and an 8-bit generation in the top bits. The
 * writer allocates ids (plan section 2), so creating a node needs no call into the engine. Index 0
 * is never a node, so the id 0 means "none" (INSERT's beforeId uses it).
 */
using NodeId = std::uint32_t;

inline constexpr std::uint32_t kIndexBits = 24;
inline constexpr std::uint32_t kIndexMask = (1U << kIndexBits) - 1U;

constexpr NodeId make_id(std::uint32_t index, std::uint32_t generation) {
  return ((generation & 0xFFU) << kIndexBits) | (index & kIndexMask);
}

constexpr std::uint32_t id_index(NodeId id) { return id & kIndexMask; }

constexpr std::uint32_t id_generation(NodeId id) { return id >> kIndexBits; }

/** The window root: index 1, generation 0. The engine creates it, and nothing can destroy it. */
inline constexpr NodeId kRootId = 1;

/** Hands out ids and reuses slots with a new generation. One per writer. */
class IdAllocator {
 public:
  /** A fresh id. Fails (returns 0) when all 2^24 - 2 slots are live. */
  NodeId allocate();

  /** Takes back an id the engine never saw (its batch was refused): same generation, reusable. */
  void give_back(NodeId id);

  /** Frees the slot of a destroyed node. Its next id carries a new generation. */
  void release(NodeId id);

 private:
  std::uint32_t next_index_ = 2;
  std::vector<NodeId> free_;
};

}  // namespace scx::tree
