// The noise and the changes of the fuzzer's generators (see fuzz_gen.h).
#include <algorithm>
#include <array>
#include <cstddef>

#include "fuzz_gen.h"
#include "scx/core/nth.h"
#include "scx/tree/op_buffer.h"

namespace scx::fuzz {

using tree::Opcode;

namespace {

constexpr std::uint32_t kOpcodeLimit = 40;

}  // namespace

void Generator::lie(Segment& segment) {
  const auto total = static_cast<std::uint32_t>(tree::kHeaderWords + segment.ops.size());
  const auto bytes = static_cast<std::uint32_t>(segment.strings.size());

  switch (rng_->below(6)) {
    case 0:
      segment.magic = rng_->word();
      break;
    case 1:
      segment.version = rng_->word();
      break;
    case 2:
      segment.write_cursor = rng_->below(tree::kHeaderWords);
      break;
    case 3:
      segment.write_cursor = total + 1 + rng_->below(8);
      break;
    case 4:
      segment.write_cursor = rng_->between(tree::kHeaderWords, total);
      break;
    default:
      segment.string_cursor =
          rng_->percent(50) ? bytes + 1 + rng_->below(8) : rng_->below(bytes + 1);
      break;
  }
}

void Generator::loose_words(Segment& segment) {
  const std::uint32_t count = rng_->below(40);

  for (std::uint32_t at = 0; at < count; ++at) {
    if (rng_->percent(25)) {
      const std::uint32_t words = rng_->below(10);

      segment.ops.push_back(rng_->below(kOpcodeLimit) | (words << 8U));
    } else {
      segment.ops.push_back(rng_->percent(50) ? rng_->below(8) : rng_->word());
    }
  }
}

void Generator::framed_noise(Segment& segment) {
  const std::uint32_t count = rng_->below(10);

  for (std::uint32_t at = 0; at < count; ++at) {
    const tree::OpInfo& info =
        nth(tree::kOpInfos, rng_->below(static_cast<std::uint32_t>(tree::kOpInfos.size())));

    const std::uint32_t extra = info.variable ? rng_->below(4) : 0;

    segment.ops.push_back(tree::op_header(info.opcode, info.words + extra));

    const bool commit = info.opcode == Opcode::kCommit;

    // A random frame number above 2^31 would make every later COMMIT of the run refuse, so most are
    // just above the last one.
    for (std::uint32_t arg = 1; arg < info.words + extra; ++arg) {
      segment.ops.push_back(commit && rng_->percent(80) ? next_seq_ + rng_->below(3)
                                                        : interesting());
    }
  }
}

void Generator::noise_segment(Segment& segment) {
  const std::uint32_t style = rng_->below(10);

  if (style < 3) {
    const std::uint32_t count = rng_->below(30);

    for (std::uint32_t at = 0; at < count; ++at) segment.ops.push_back(rng_->word());
  } else if (style < 7) {
    loose_words(segment);
  } else {
    framed_noise(segment);
  }

  if (rng_->percent(10)) lie(segment);
}

void Generator::random_words(Rng& rng, Batch& batch, const tree::Tree& tree) {
  begin(rng, batch, tree, 0);
  noise_segment(current());

  if (rng.percent(20)) {
    batch.open();
    noise_segment(current());
  }
}

// Changes to a batch

void Generator::collect_starts(const Segment& segment) {
  starts_.clear();
  std::size_t at = 0;

  while (at < segment.ops.size()) {
    const std::uint32_t words = tree::op_header_words(nth(segment.ops, at));

    if (words == 0) return;
    starts_.push_back(static_cast<std::uint32_t>(at));
    at += words;
  }
}

Segment& Generator::pick_segment() {
  return batch_->at(rng_->below(static_cast<std::uint32_t>(batch_->size())));
}

void Generator::m_word() {
  Segment& segment = pick_segment();

  if (segment.ops.empty()) return;
  nth(segment.ops, rng_->below(static_cast<std::uint32_t>(segment.ops.size()))) = interesting();
}

void Generator::m_flip() {
  Segment& segment = pick_segment();

  if (segment.ops.empty()) return;
  nth(segment.ops, rng_->below(static_cast<std::uint32_t>(segment.ops.size()))) ^=
      1U << rng_->below(32);
}

void Generator::m_count() {
  Segment& segment = pick_segment();

  collect_starts(segment);

  if (starts_.empty()) return;

  std::uint32_t& header =
      nth(segment.ops, nth(starts_, rng_->below(static_cast<std::uint32_t>(starts_.size()))));

  const std::uint32_t words = tree::op_header_words(header);
  std::uint32_t changed = rng_->percent(50) ? words + 1 : words - 1;

  if (rng_->percent(10)) changed = 0;

  header = (header & 0xFFU) | (changed << 8U);
}

void Generator::m_opcode() {
  Segment& segment = pick_segment();

  collect_starts(segment);

  if (starts_.empty()) return;

  std::uint32_t& header =
      nth(segment.ops, nth(starts_, rng_->below(static_cast<std::uint32_t>(starts_.size()))));

  header = (header & ~0xFFU) | rng_->below(kOpcodeLimit);
}

void Generator::m_truncate() {
  Segment& segment = pick_segment();
  const std::size_t cut = std::min<std::size_t>(rng_->between(1, 3), segment.ops.size());

  segment.ops.resize(segment.ops.size() - cut);
}

void Generator::m_append() {
  Segment& segment = pick_segment();
  const std::uint32_t count = rng_->between(1, 4);

  for (std::uint32_t at = 0; at < count; ++at) segment.ops.push_back(interesting());
}

void Generator::m_lie() { lie(pick_segment()); }

void Generator::m_string() {
  Segment& segment = pick_segment();

  if (segment.strings.empty()) {
    lie(segment);

    return;
  }

  const std::uint32_t at = rng_->below(static_cast<std::uint32_t>(segment.strings.size()));

  nth(segment.strings, at) = rng_->percent(50) ? 0xFFU : 0xC0U;
}

/** The segment that holds the COMMIT becomes a chunk: a new, empty segment is the one applied. */
void Generator::m_chunk_commit() { batch_->open(); }

void Generator::m_duplicate() {
  Segment& segment = pick_segment();

  collect_starts(segment);

  if (starts_.empty()) return;
  const std::uint32_t start = nth(starts_, rng_->below(static_cast<std::uint32_t>(starts_.size())));

  const std::size_t words = std::min<std::size_t>(tree::op_header_words(nth(segment.ops, start)),
                                                  segment.ops.size() - start);

  const auto from = segment.ops.begin() + static_cast<std::ptrdiff_t>(start);
  const std::vector<std::uint32_t> copy(from, from + static_cast<std::ptrdiff_t>(words));

  segment.ops.insert(from + static_cast<std::ptrdiff_t>(words), copy.begin(), copy.end());
}

void Generator::m_seq() {
  for (std::size_t index = 0; index < batch_->size(); ++index) {
    Segment& segment = batch_->at(index);

    collect_starts(segment);

    for (const std::uint32_t start : starts_) {
      const bool commit = tree::op_header_opcode(nth(segment.ops, start)) ==
                          static_cast<std::uint32_t>(Opcode::kCommit);

      if (!commit || start + 1 >= segment.ops.size()) continue;
      const std::uint32_t seen = tree_->frame_seq();

      nth(segment.ops, start + 1) =
          rng_->percent(2) ? 0xFFFFFFFFU : seen - rng_->below(std::min(seen, 1U) + 1);

      return;
    }
  }
}

void Generator::mutate() {
  static constexpr std::array<Emit, 11> kChanges = {
      &Generator::m_word,      &Generator::m_flip,     &Generator::m_count,
      &Generator::m_opcode,    &Generator::m_truncate, &Generator::m_append,
      &Generator::m_lie,       &Generator::m_string,   &Generator::m_chunk_commit,
      &Generator::m_duplicate, &Generator::m_seq,
  };

  const std::uint32_t count = rng_->percent(30) ? rng_->between(2, 3) : 1;

  for (std::uint32_t change = 0; change < count; ++change) {
    (this->*nth(kChanges, rng_->below(static_cast<std::uint32_t>(kChanges.size()))))();
  }
}

}  // namespace scx::fuzz
