#pragma once

#include <array>
#include <atomic>
#include <bit>
#include <cstdint>

#include "scx/core/nth.h"
#include "scx/tree/schema.h"

namespace scx::tree {

/**
 * The live-slot table (plan section 2): high-frequency numbers (meters, the playhead, scroll
 * offsets) that the engine's own code writes and painting reads, with no op and no JS call in
 * between. BIND_LIVE ties a paint prop of a node to a slot; paint reads the slot each frame.
 *
 * Each slot is one relaxed atomic word, so a render thread added in Phase 4 can read while the
 * main thread writes without a lock and without a torn value. Two slots written one after the
 * other (the left and right meter) can still be seen from two different writes; that is accepted
 * for meters.
 *
 * A write does not ask for a frame: whoever writes slots invalidates the window, or the on-demand
 * loop (D-40) never draws the new value.
 */
class LiveSlots {
 public:
  /** The slot's value, or 0 for a slot past the table. */
  float get(std::uint32_t slot) const {
    if (slot >= kMaxLiveSlots) return 0.0F;

    return std::bit_cast<float>(nth(bits_, slot).load(std::memory_order_relaxed));
  }

  /** Stores a value; a slot past the table is ignored. */
  void set(std::uint32_t slot, float value) {
    if (slot >= kMaxLiveSlots) return;
    nth(bits_, slot).store(std::bit_cast<std::uint32_t>(value), std::memory_order_relaxed);
  }

 private:
  std::array<std::atomic<std::uint32_t>, kMaxLiveSlots> bits_{};
};

}  // namespace scx::tree
