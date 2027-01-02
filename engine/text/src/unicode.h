#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace scx::text {

struct CodePoint {
  char32_t value = 0;
  std::uint32_t length = 1;
};

/** The code point that starts at `at`, which must be inside the text. */
CodePoint decode(std::string_view text, std::size_t at);

/** The start of the code point that `at` is in, or `at` itself at a start or past the end. */
std::size_t code_point_start(std::string_view text, std::size_t at);

/** White space that hangs past the end of a line: it can end a line and it has no ink. */
bool is_hanging_space(char32_t point);

/** Default_Ignorable_Code_Point: it may have no glyph, and its cluster still keeps its face. */
bool is_default_ignorable(char32_t point);

/** UTS #51's Emoji_Presentation, from emoji_data.inc. */
bool is_emoji_presentation(char32_t point);

/** The bytes of the hard break at `at` (BK, CR, LF and NL of UAX #14; CR LF is one), or 0. */
std::size_t hard_break_length(std::string_view text, std::size_t at);

/** The bytes of the hard break that ends at `at`, or 0. */
std::size_t hard_break_before(std::string_view text, std::size_t at);

/** A paragraph's bytes without its hard break, and where the next one starts. */
struct ParagraphSpan {
  std::size_t start = 0;
  std::size_t end = 0;
  std::size_t next = 0;
  /** False for the last paragraph. Text that ends in a hard break ends in an empty paragraph. */
  bool broken = false;
};

ParagraphSpan paragraph_at(std::string_view text, std::size_t start);

/** ASCII without the controls: each byte is a grapheme cluster of its own (CR LF is one of two),
 * and none is an emoji, a mark or strong to the right. */
inline bool is_plain(std::string_view text) {
  return std::ranges::all_of(text, [](char byte) { return byte >= ' ' && byte <= '~'; });
}

/** What is at a byte of a paragraph. A byte inside a code point has no flag. */
using ByteFlags = std::uint8_t;

inline constexpr ByteFlags kClusterStart = 1U;

/** A line may start here. Always a cluster start too. */
inline constexpr ByteFlags kBreakBefore = 2U;

/** The cluster that starts here is one hanging space. */
inline constexpr ByteFlags kHangs = 4U;

}  // namespace scx::text