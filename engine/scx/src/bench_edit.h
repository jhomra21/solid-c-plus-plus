#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "scx/tree/document.h"
#include "scx/tree/node_id.h"

namespace scx::detail {

/** What --bench changes before each frame (engine/scx/README.md): nothing, or one of three. */
enum class BenchEditMode : std::uint8_t { kNone, kTouch, kMove, kCold };

/**
 * The edits of --bench-touch and --bench-move. Before each frame it writes one batch through the
 * document's own writer (the one mutation path) and applies it, so the frame's `work` holds the
 * apply, the marks, the incremental compare and the batch patch or rebuild. It bypasses the
 * reconciler: that is safe only because a bench run takes no input and never calls the view again.
 * kCold changes nothing in the tree: the caller drops the kept frame instead.
 */
class BenchEdit {
 public:
  BenchEdit(BenchEditMode mode, std::uint32_t count) : mode_(mode), count_(count) {}

  BenchEditMode mode() const { return mode_; }
  std::uint32_t count() const { return count_; }

  /** How many nodes the edit changes each frame (known after the first apply). */
  std::uint32_t targets() const { return static_cast<std::uint32_t>(targets_.size()); }

  /** Whether this mode writes a batch before each frame. */
  bool writes() const { return mode_ == BenchEditMode::kTouch || mode_ == BenchEditMode::kMove; }

  /** Writes and applies this frame's batch. Empty when it went in, else why not. */
  std::string apply(tree::Document& document);

 private:
  /** Every k-th drawing node (one with a fill of its own, the root excepted) in pre-order, at most
   * `count_`. */
  void pick(const tree::Tree& tree);

  BenchEditMode mode_;
  std::uint32_t count_;
  std::vector<tree::NodeId> targets_;
  bool picked_ = false;
  bool flip_ = false;
};

}  // namespace scx::detail
