#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <vector>

#include "scx/tree/reason.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** Ops a writer flushed before its COMMIT: the words after the header, and their strings. */
struct Chunk {
  std::vector<std::uint32_t> ops;
  std::vector<std::uint8_t> strings;
};

/** What a batch did, counted so that ops the engine only stores or ignores are not silent. */
struct ApplyStats {
  std::uint32_t ops = 0;
  std::uint32_t commits = 0;
  /** LISTEN: the mask is stored on the node. Events reach handlers through the event buffer (M4).
   */
  std::uint32_t listens = 0;
  /** BIND_LIVE: the binding is stored, and paint reads the slot every frame. */
  std::uint32_t live_bindings = 0;
  /** ANIMATE: validated, then ignored. There is no motion engine before Phase 4. */
  std::uint32_t animates_ignored = 0;
  /** COMMAND: validated, then ignored. Focus, scroll and selection arrive in Phase 4. */
  std::uint32_t commands_ignored = 0;
  /** Ops run, by opcode value (index 0 is unused), so a trace can say what a batch did. */
  std::array<std::uint32_t, kOpInfos.size() + 1> by_opcode{};
};

enum class ApplyStatus : std::uint8_t {
  /** Every op up to the last COMMIT ran. */
  kApplied,
  /** Nothing was committed, so nothing ran. The ops stay buffered for a later COMMIT. */
  kPending,
  /** A bad op, or bad framing, dropped the batch. The tree is as it was before. */
  kRejected,
};

struct ApplyResult {
  ApplyStatus status = ApplyStatus::kPending;
  Reason reason = Reason::kNone;
  std::string detail;
  /** The batch position of the op that failed, counting chunks first. */
  std::uint32_t op_index = 0;
  /** The frame number of the last COMMIT applied, or the tree's current one. */
  std::uint32_t frame_seq = 0;
  /** Words of the buffer's ops (after the header) that the batch used up. */
  std::size_t consumed_words = 0;
  ApplyStats stats;
};

/** Frames the ops of a flushed chunk: whole ops only, and no COMMIT. */
Rejection check_chunk(const Chunk& chunk);

/**
 * Validates and applies one batch to the tree: the chunks in order, then the buffer's ops up to
 * and including its last COMMIT. All or nothing: any failure rolls the tree back.
 */
ApplyResult decode_batch(Tree& tree, std::span<const Chunk> chunks,
                         std::span<const std::uint32_t> ops, std::span<const std::uint8_t> strings);

}  // namespace scx::tree
