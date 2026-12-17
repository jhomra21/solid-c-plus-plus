#pragma once

#include <cstdint>
#include <vector>

#include "fuzz_batch.h"
#include "fuzz_rng.h"
#include "scx/tree/document.h"
#include "scx/tree/event_buffer.h"

namespace scx::fuzz {

/**
 * A writer that flushes chunks and does not stop. Chunks of cheap valid ops go in until the pending
 * words are near the limit (over = false, then a COMMIT runs them all) or past it (over = true: the
 * chunk that does not fit is refused and the apply drops the batch with pending_chunk_limit). Phase
 * 2 M1 failure 8.
 */
Played flood(tree::Document& document, Rng& rng, std::vector<std::uint32_t>& scratch, bool over);

struct EventCounts {
  std::uint64_t drains = 0;
  std::uint64_t accepted = 0;
  std::uint64_t refused = 0;
};

/**
 * Fills the event buffer with a few valid records, sometimes writes a random word into it the way a
 * JS host could, and drains it. A clean buffer must drain to exactly what was pushed; a damaged one
 * may be refused, but never crash. Empty on success.
 */
std::string drain_fuzz(tree::EventBuffer& buffer, Rng& rng, EventCounts& counts);

}  // namespace scx::fuzz
