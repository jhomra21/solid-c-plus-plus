#pragma once

#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

#include "scx/core/nth.h"
#include "scx/tree/schema.h"

namespace scx::tree {

/** Word positions in the header. */
inline constexpr std::size_t kHeaderMagic = 0;
inline constexpr std::size_t kHeaderVersion = 1;
inline constexpr std::size_t kHeaderWriteCursor = 2;
inline constexpr std::size_t kHeaderStringCursor = 3;
inline constexpr std::size_t kHeaderFrameSeq = 4;

inline constexpr std::size_t kDefaultOpWords = 65536;
inline constexpr std::size_t kDefaultStringBytes = 262144;

/** The op word: the opcode in the low 8 bits, the word count (header included) above them. */
constexpr std::uint32_t op_header(Opcode opcode, std::uint32_t word_count) {
  return static_cast<std::uint32_t>(opcode) | (word_count << 8U);
}

constexpr std::uint32_t op_header_opcode(std::uint32_t word) { return word & 0xFFU; }

constexpr std::uint32_t op_header_words(std::uint32_t word) { return word >> 8U; }

/**
 * The op buffer and the string arena (plan section 2). The engine owns both and a writer only fills
 * them: the header is five u32 words (magic, protocolVersion, writeCursor, stringCursor,
 * frameSeq), the ops follow from word 5, and strings are UTF-8 bytes referenced by offset and
 * length. The cursors are the engine's view of how much is valid; a writer advances writeCursor
 * only after a whole op is in place. The event buffer and the live slots (M3, M4) will be sibling
 * buffers with their own headers, not part of this one.
 */
class OpBuffer {
 public:
  OpBuffer(std::size_t word_capacity, std::size_t string_capacity);
  OpBuffer() : OpBuffer(kDefaultOpWords, kDefaultStringBytes) {}

  std::span<std::uint32_t> words() { return words_; }
  std::span<const std::uint32_t> words() const { return words_; }
  std::span<std::uint8_t> strings() { return strings_; }
  std::span<const std::uint8_t> strings() const { return strings_; }

  std::uint32_t write_cursor() const { return nth(words_, kHeaderWriteCursor); }
  std::uint32_t string_cursor() const { return nth(words_, kHeaderStringCursor); }
  std::uint32_t frame_seq() const { return nth(words_, kHeaderFrameSeq); }

  void set_write_cursor(std::uint32_t cursor) { nth(words_, kHeaderWriteCursor) = cursor; }
  void set_string_cursor(std::uint32_t cursor) { nth(words_, kHeaderStringCursor) = cursor; }
  void set_frame_seq(std::uint32_t seq) { nth(words_, kHeaderFrameSeq) = seq; }

  /** Empties the ops and strings and writes magic and version. Keeps frameSeq. */
  void reset();

  /**
   * Replaces the contents with exactly these words and bytes, header included, and the capacities
   * with their sizes. The cursors are copied as given, so a replay script can lie about them.
   * Fewer than five words are padded with zeros, which is a header with no magic.
   */
  void assign(std::span<const std::uint32_t> words, std::span<const std::uint8_t> strings);

 private:
  std::vector<std::uint32_t> words_;
  std::vector<std::uint8_t> strings_;
};

}  // namespace scx::tree
