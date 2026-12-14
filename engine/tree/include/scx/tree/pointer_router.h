#pragma once

#include <cstdint>
#include <optional>

#include "scx/tree/event_buffer.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** One pointer input, from the OS or from a script, in window logical points. */
struct PointerInput {
  enum class Kind : std::uint8_t {
    kDown,
    kUp,
    /** The press was taken away (the window lost the mouse): forget it. */
    kCancel,
  };

  Kind kind = Kind::kDown;
  float x = 0;
  float y = 0;
  std::uint32_t time_ms = 0;
};

/** What routing one input did: the node under the point and the records it appended. */
struct Routed {
  std::optional<HitResult> hit;
  std::uint32_t records = 0;
};

/**
 * Turns pointer input into event records (the one input path, plan section 2): the point is
 * hit-tested, and a record goes to the nearest node, the hit one or an ancestor, whose LISTEN
 * mask has the event's bit. A press is a down and an up that reach the same listener of
 * `press`; the listener is found again at the up, so a node destroyed in between, or a new node
 * in its recycled slot (another generation, another id), never gets the press.
 */
class PointerRouter {
 public:
  Routed route(const Tree& tree, const LiveSlots& live, const PointerInput& input,
               EventBuffer& events);

 private:
  /** The press listener the pointer went down on, 0 when none. */
  NodeId press_target_ = 0;
};

}  // namespace scx::tree
