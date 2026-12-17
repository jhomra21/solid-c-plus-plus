#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <vector>

#include "scx/tree/document.h"

namespace scx::fuzz {

/** One buffer as the engine will see it: ops, strings, and a header that may lie. */
struct Segment {
  std::vector<std::uint32_t> ops;
  std::vector<std::uint8_t> strings;
  std::uint32_t magic = tree::kProtocolMagic;
  std::uint32_t version = tree::kProtocolVersion;
  std::optional<std::uint32_t> write_cursor;
  std::optional<std::uint32_t> string_cursor;

  void clear();
  /** The header, then the ops: the words of the record scx-ops-replay would load. */
  void words_into(std::vector<std::uint32_t>& out) const;
};

/**
 * What a writer hands the engine for one batch: every segment but the last is flushed as a chunk,
 * the last is applied. The segments keep their capacity from batch to batch, so the hot loop does
 * not allocate for them once the largest batch has been seen (D-58 F).
 */
class Batch {
 public:
  void clear() { used_ = 0; }
  Segment& open();
  Segment& at(std::size_t index);
  const Segment& at(std::size_t index) const;
  std::size_t size() const { return used_; }
  /** The most words one segment holds, header included. */
  std::size_t peak_segment_words() const;

 private:
  std::vector<Segment> segments_;
  std::size_t used_ = 0;
};

struct Played {
  tree::ApplyResult result;
  std::uint32_t chunks_flushed = 0;
  std::uint32_t chunks_refused = 0;
  std::size_t peak_pending_words = 0;
};

/** Takes the writer's path into the document: flush each chunk through the buffer, then apply. */
Played play(tree::Document& document, const Batch& batch, std::vector<std::uint32_t>& scratch);

/** The batch as an scx-ops-replay script (chunks are kind 1, the last segment kind 0). */
std::vector<std::uint8_t> replay_script(const Batch& batch);

}  // namespace scx::fuzz
