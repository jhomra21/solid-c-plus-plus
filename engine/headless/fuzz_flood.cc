#include "fuzz_flood.h"

#include <algorithm>
#include <bit>
#include <string>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/tree/op_buffer.h"

namespace scx::fuzz {

namespace {

constexpr std::uint32_t kListenWords = 3;
constexpr std::uint32_t kMargin = 64;

void fill_chunk(std::vector<std::uint32_t>& scratch, std::uint32_t ops) {
  scratch.assign({tree::kProtocolMagic, tree::kProtocolVersion, tree::kHeaderWords + ops, 0, 0});

  for (std::uint32_t at = 0; at < ops; at += kListenWords) {
    scratch.push_back(tree::op_header(tree::Opcode::kListen, kListenWords));
    scratch.push_back(tree::kRootId);
    scratch.push_back(0);
  }
}

}  // namespace

Played flood(tree::Document& document, Rng& rng, std::vector<std::uint32_t>& scratch, bool over) {
  constexpr std::uint32_t kLimit = tree::kMaxPendingChunkWords;

  const std::uint32_t target =
      over ? kLimit + kMargin + rng.below(kLimit / 2)
           : (kLimit / 2) + kMargin + rng.below((kLimit / 2) - (2 * kMargin));

  const std::uint32_t chunks = rng.between(3, 6);

  const std::uint32_t per_chunk =
      std::max(kListenWords, ((target / chunks) / kListenWords) * kListenWords);

  Played played;

  for (std::uint32_t chunk = 0; chunk < chunks; ++chunk) {
    fill_chunk(scratch, per_chunk);
    document.buffer().assign(scratch, {});
    ++played.chunks_flushed;

    if (!document.flush_chunk(document.buffer())) ++played.chunks_refused;
    played.peak_pending_words = std::max(played.peak_pending_words, document.pending_chunk_words());
  }

  scratch.assign({tree::kProtocolMagic, tree::kProtocolVersion, tree::kHeaderWords + 2, 0, 0});
  scratch.push_back(tree::op_header(tree::Opcode::kCommit, 2));
  scratch.push_back(document.tree().frame_seq() + 1);
  document.buffer().assign(scratch, {});
  played.result = document.apply();

  return played;
}

namespace {

constexpr std::uint32_t kEventCapacity = 8;

std::string_view check_clean(const tree::DrainedEvents& drained, std::uint32_t pushed,
                             std::uint32_t attempted) {
  if (drained.records.size() != pushed)
    return "a clean event buffer drained the wrong number of records";

  if (drained.dropped != attempted - pushed) return "a clean event buffer lost its dropped count";

  return {};
}

}  // namespace

std::string drain_fuzz(tree::EventBuffer& buffer, Rng& rng, EventCounts& counts) {
  const std::uint32_t attempted = rng.below(12);
  std::uint32_t pushed = 0;

  for (std::uint32_t at = 0; at < attempted; ++at) {
    const tree::EventRecord record{
        .kind = 1U << rng.below(12),
        .id = rng.word(),
        .x = static_cast<float>(rng.below(1000)),
        .y = static_cast<float>(rng.below(1000)),
        .time_ms = rng.word(),
    };

    if (buffer.push(record)) ++pushed;
  }

  const bool damaged = rng.percent(50);
  const std::span<std::uint32_t> words = buffer.words();

  for (std::uint32_t hit = damaged ? rng.between(1, 2) : 0; hit > 0; --hit) {
    const auto at = rng.below(static_cast<std::uint32_t>(words.size()));

    nth(words, at) = rng.percent(50) ? rng.word() : rng.below(kEventCapacity * 8);
  }

  const auto drained = buffer.drain();

  ++counts.drains;

  if (drained) {
    ++counts.accepted;

    return damaged ? std::string() : std::string(check_clean(*drained, pushed, attempted));
  }

  ++counts.refused;

  return damaged ? std::string() : "a clean event buffer was refused: " + drained.error();
}

}  // namespace scx::fuzz
