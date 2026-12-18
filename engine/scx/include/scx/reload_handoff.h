#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/tree/document.h"

namespace scx {

/**
 * One piece of engine-side state that survives a reload (D-61 Q3, Rune's hot_state): bytes the
 * engine kept for a node, found again by that node's path. A reload loses all JS state, so only
 * what the engine itself holds (a scroll offset, a running animation, from Phase 4) can use this.
 */
struct HandoffEntry {
  /** The node's path in the old tree, as node_path() writes it. */
  std::string path;
  /** Which kind of state it is, for the hook that restores it ("scroll"). */
  std::string kind;
  std::vector<std::uint8_t> bytes;
};

/**
 * The path of a node: the keys of the nodes from the root down, joined by '/' ("page/switch/knob").
 * A node with no key counts as "#N", N being its position among its parent's children. The root's
 * path is empty. A '/', '%' or a leading '#' inside a key is written as %2F, %25 and %23. Empty
 * for a node that is not in the tree below the root (nullopt).
 */
std::optional<std::string> node_path(const tree::Tree& tree, std::uint32_t index);

/** The slot index of the node at a path, or nullopt. With two siblings of one key, the first. */
std::optional<std::uint32_t> find_node_path(const tree::Tree& tree, std::string_view path);

/**
 * What a reload asks of the engine's own state: save() is called with the old document before it
 * is torn down, restore() with the new one after the new bundle loaded and applied, and gets only
 * what was saved. Phase 2 has nothing to hand over, so the default hook saves nothing; the calls
 * still happen on every reload, and the E2E probe hook (SCX_DEV_HANDOFF_PROBE=1) uses them.
 */
class ReloadHandoff {
 public:
  ReloadHandoff() = default;
  ReloadHandoff(const ReloadHandoff&) = delete;
  ReloadHandoff& operator=(const ReloadHandoff&) = delete;
  ReloadHandoff(ReloadHandoff&&) = delete;
  ReloadHandoff& operator=(ReloadHandoff&&) = delete;
  virtual ~ReloadHandoff() = default;

  virtual std::vector<HandoffEntry> save(const tree::Document& old_document) = 0;
  /** Returns how many entries found their node and were applied. */
  virtual std::size_t restore(tree::Document& new_document,
                              std::span<const HandoffEntry> entries) = 0;
};

/** The Phase 2 hook: carries nothing. */
std::shared_ptr<ReloadHandoff> make_empty_handoff();

/** The E2E hook: saves one entry per keyed node and restores those whose path exists again. */
std::shared_ptr<ReloadHandoff> make_probe_handoff();

}  // namespace scx
