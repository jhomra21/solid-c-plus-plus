#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>

#include "scx/tree/reason.h"
#include "scx/tree/schema.h"

namespace scx::fuzz {

inline constexpr std::size_t kReasonCount =
    static_cast<std::size_t>(tree::Reason::kPendingChunkLimit) + 1;

inline constexpr std::size_t kOpcodeCount = tree::kOpInfos.size() + 1;
inline constexpr std::size_t kGeneratorCount = 4;

/** What a run did, counted so the report can show that every path was reached. */
struct Stats {
  std::uint64_t applied = 0;
  std::uint64_t pending = 0;
  std::uint64_t rejected = 0;
  std::array<std::uint64_t, kReasonCount> reasons{};
  /** Ops the decoder ran, by opcode, and of those the ones in batches that were applied. */
  std::array<std::uint64_t, kOpcodeCount> seen{};
  std::array<std::uint64_t, kOpcodeCount> applied_ops{};
  std::array<std::uint64_t, kGeneratorCount> generators{};
  std::uint64_t chunks_flushed = 0;
  std::uint64_t chunks_refused = 0;
  std::size_t peak_pending_words = 0;
  std::uint64_t drains = 0;
  std::uint64_t drains_accepted = 0;
  std::uint64_t drains_refused = 0;
  std::uint64_t invariant_checks = 0;
  std::uint64_t unchanged_checks = 0;
  std::uint64_t layout_frames = 0;
  std::uint64_t restarts = 0;
  std::uint32_t peak_nodes = 0;
  std::size_t peak_batch_words = 0;
};

/** What the report says besides the counts. */
struct RunInfo {
  std::uint64_t seed = 0;
  std::uint64_t batches = 0;
  std::uint32_t layout_every = 0;
  bool damage_check = true;
  std::uint32_t final_nodes = 0;
  std::string final_hash;
  std::string layout_hash;
  std::uint64_t wall_ms = 0;
};

/** The report as one JSON object. */
std::string report_json(const RunInfo& info, const Stats& stats);

}  // namespace scx::fuzz
