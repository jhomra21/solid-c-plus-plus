#include "fuzz_batch.h"

#include <algorithm>

#include "scx/core/nth.h"

namespace scx::fuzz {

void Segment::clear() {
  ops.clear();
  strings.clear();
  magic = tree::kProtocolMagic;
  version = tree::kProtocolVersion;
  write_cursor.reset();
  string_cursor.reset();
}

void Segment::words_into(std::vector<std::uint32_t>& out) const {
  out.clear();
  out.push_back(magic);
  out.push_back(version);
  out.push_back(write_cursor.value_or(static_cast<std::uint32_t>(tree::kHeaderWords + ops.size())));
  out.push_back(string_cursor.value_or(static_cast<std::uint32_t>(strings.size())));
  out.push_back(0);
  out.insert(out.end(), ops.begin(), ops.end());
}

Segment& Batch::open() {
  if (used_ == segments_.size()) segments_.emplace_back();
  Segment& segment = nth(segments_, used_);

  ++used_;
  segment.clear();

  return segment;
}

Segment& Batch::at(std::size_t index) { return nth(segments_, index); }

const Segment& Batch::at(std::size_t index) const { return nth(segments_, index); }

std::size_t Batch::peak_segment_words() const {
  std::size_t peak = 0;

  for (std::size_t index = 0; index < used_; ++index) {
    peak = std::max(peak, nth(segments_, index).ops.size() + tree::kHeaderWords);
  }

  return peak;
}

Played play(tree::Document& document, const Batch& batch, std::vector<std::uint32_t>& scratch) {
  Played played;

  for (std::size_t index = 0; index < batch.size(); ++index) {
    const Segment& segment = batch.at(index);

    segment.words_into(scratch);
    document.buffer().assign(scratch, segment.strings);

    if (index + 1 == batch.size()) {
      played.result = document.apply();

      continue;
    }

    ++played.chunks_flushed;

    if (!document.flush_chunk(document.buffer())) ++played.chunks_refused;
    played.peak_pending_words = std::max(played.peak_pending_words, document.pending_chunk_words());
  }

  return played;
}

namespace {

void put_u32(std::vector<std::uint8_t>& out, std::uint32_t word) {
  for (std::uint32_t shift = 0; shift < 32; shift += 8) {
    out.push_back(static_cast<std::uint8_t>((word >> shift) & 0xFFU));
  }
}

}  // namespace

std::vector<std::uint8_t> replay_script(const Batch& batch) {
  std::vector<std::uint8_t> out;
  std::vector<std::uint32_t> words;

  for (std::size_t index = 0; index < batch.size(); ++index) {
    const Segment& segment = batch.at(index);

    segment.words_into(words);
    put_u32(out, index + 1 == batch.size() ? 0U : 1U);
    put_u32(out, static_cast<std::uint32_t>(words.size()));
    put_u32(out, static_cast<std::uint32_t>(segment.strings.size()));

    for (const std::uint32_t word : words) put_u32(out, word);
    out.insert(out.end(), segment.strings.begin(), segment.strings.end());

    while (out.size() % 4 != 0) out.push_back(0);
  }

  return out;
}

}  // namespace scx::fuzz
