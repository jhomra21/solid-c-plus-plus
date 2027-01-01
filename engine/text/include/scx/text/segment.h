#pragma once

#include <cstddef>
#include <string_view>

namespace scx::text {

/*
 * Boundaries in valid UTF-8 without a layout: extended grapheme clusters and words (UAX #29), and
 * the UTF-16 offsets the operating systems count in. Every offset given and returned is a byte
 * offset, except where a name says utf16. An offset past the end counts as the end, and one inside
 * a cluster or a code point is moved to a boundary, never returned.
 */

/** The first cluster boundary after `offset`; the end of the text when there is none. */
std::size_t next_grapheme(std::string_view text, std::size_t offset);

/** The last cluster boundary before `offset`; 0 when there is none. */
std::size_t prev_grapheme(std::string_view text, std::size_t offset);

/* A word step reads the paragraph around the offset and allocates one byte for each of its bytes.
 */

/** The first word boundary after `offset` that white space does not follow, or the end. */
std::size_t next_word(std::string_view text, std::size_t offset);

/** The last word boundary before `offset` that white space does not follow, or 0. */
std::size_t prev_word(std::string_view text, std::size_t offset);

/** False for an offset past the end. */
bool is_grapheme_boundary(std::string_view text, std::size_t offset);

/* The functions below read the text from its start. */

/** The UTF-16 code units the text takes. */
std::size_t utf16_length(std::string_view text);

/** The byte offset of a UTF-16 offset. One between the halves of a pair gives the pair's start. */
std::size_t utf16_to_byte(std::string_view text, std::size_t units);

/** The UTF-16 offset of a byte offset. One inside a code point gives the code point's start. */
std::size_t byte_to_utf16(std::string_view text, std::size_t offset);

}  // namespace scx::text