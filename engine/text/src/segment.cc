#include "scx/text/segment.h"

#include <graphemebreak.h>
#include <wordbreak.h>

#include <algorithm>
#include <array>
#include <cstddef>
#include <iterator>
#include <string>
#include <vector>

#include "scx/core/nth.h"
#include "unicode.h"

namespace scx::text {

namespace {

constexpr std::size_t kFirstWindow = 64;
constexpr char32_t kFirstAstral = 0x10000;

const utf8_t* bytes_of(std::string_view text) {
  // SAFETY: libunibreak takes UTF-8 as unsigned bytes; char may be read through unsigned char.
  return reinterpret_cast<const utf8_t*>(text.data());
}

/** Whether two code points next to each other, with nothing around them, are two clusters. */
bool pair_breaks(std::string_view first, std::string_view second) {
  std::array<char, 8> text{};
  std::array<char, 8> breaks{};
  const std::size_t size = first.size() + second.size();

  std::ranges::copy(first, text.begin());
  std::ranges::copy(second, std::next(text.begin(), static_cast<std::ptrdiff_t>(first.size())));

  set_graphemebreaks_utf8(bytes_of({text.data(), size}), size, "", breaks.data());

  return nth(breaks, first.size() - 1) == GRAPHEMEBREAK_BREAK;
}

std::string_view point_at(std::string_view text, std::size_t at) {
  return text.substr(at, decode(text, at).length);
}

/**
 * Whether `at` is a boundary whatever comes before the code point in front of it. The rules that
 * look further back (GB9c, GB11) only join after a mark or a joiner, and the one that counts flags
 * (GB12, GB13) is about pairs that do not break on their own.
 */
bool breaks_surely(std::string_view text, std::size_t at) {
  const std::string_view before = point_at(text, code_point_start(text, at - 1));

  return pair_breaks("a", before) && pair_breaks(before, point_at(text, at));
}

/** A cluster boundary at or before `at` from which the clusters can be found. */
std::size_t sure_boundary(std::string_view text, std::size_t at) {
  while (at > 0 && !breaks_surely(text, at)) at = code_point_start(text, at - 1);

  return at;
}

/** The first boundary after `offset`, given a boundary `from` at or before it. */
std::size_t boundary_after(std::string_view text, std::size_t from, std::size_t offset) {
  std::vector<char> breaks;

  for (std::size_t window = kFirstWindow;; window *= 2) {
    const std::size_t size = code_point_start(text, std::min(text.size(), offset + window)) - from;

    breaks.resize(size);
    set_graphemebreaks_utf8(bytes_of(text.substr(from)), size, "", breaks.data());

    // The last byte of a window always says break, for the window ends there.
    for (std::size_t at = offset + 1; at < from + size; ++at) {
      if (nth(breaks, at - from - 1) == GRAPHEMEBREAK_BREAK) return at;
    }

    if (from + size >= text.size()) return text.size();
  }
}

/** The bytes of the paragraph around `offset`, with its hard break. No word crosses its edges. */
ParagraphSpan paragraph_around(std::string_view text, std::size_t offset) {
  while (offset > 0 && hard_break_before(text, offset) == 0) --offset;

  return paragraph_at(text, offset);
}

/** The word boundaries of one paragraph, as the byte after each. */
std::vector<char> word_breaks(std::string_view text, const ParagraphSpan& span) {
  const std::string_view paragraph = text.substr(span.start, span.next - span.start);
  std::vector<char> breaks(paragraph.size());

  set_wordbreaks_utf8(bytes_of(paragraph), paragraph.size(), "", breaks.data());

  return breaks;
}

bool is_space_at(std::string_view text, std::size_t at) {
  return at < text.size() &&
         (is_hanging_space(decode(text, at).value) || hard_break_length(text, at) > 0);
}

}  // namespace

std::size_t next_grapheme(std::string_view text, std::size_t offset) {
  if (offset >= text.size()) return text.size();
  const std::size_t from = sure_boundary(text, code_point_start(text, offset));

  return boundary_after(text, from, offset);
}

std::size_t prev_grapheme(std::string_view text, std::size_t offset) {
  offset = std::min(offset, text.size());

  if (offset == 0) return 0;
  std::size_t at = sure_boundary(text, code_point_start(text, offset - 1));

  // Runs of flags and of joined emoji have no sure boundary inside, so the walk is from their
  // start.
  for (std::size_t next = boundary_after(text, at, at); next < offset;) {
    at = next;
    next = boundary_after(text, at, at);
  }

  return at;
}

bool is_grapheme_boundary(std::string_view text, std::size_t offset) {
  if (offset == 0 || offset >= text.size()) return offset <= text.size();

  return next_grapheme(text, offset - 1) == offset;
}

std::size_t next_word(std::string_view text, std::size_t offset) {
  while (offset < text.size()) {
    const ParagraphSpan span = paragraph_around(text, offset);
    const std::vector<char> breaks = word_breaks(text, span);

    for (std::size_t at = offset + 1; at <= span.next; ++at) {
      const bool boundary = nth(breaks, at - span.start - 1) == WORDBREAK_BREAK;

      if (boundary && !is_space_at(text, at)) return at;
    }

    offset = span.next;
  }

  return text.size();
}

std::size_t prev_word(std::string_view text, std::size_t offset) {
  offset = std::min(offset, text.size());

  while (offset > 0) {
    const ParagraphSpan span = paragraph_around(text, offset - 1);
    const std::vector<char> breaks = word_breaks(text, span);

    for (std::size_t at = offset - 1; at > span.start; --at) {
      const bool boundary = nth(breaks, at - span.start - 1) == WORDBREAK_BREAK;

      if (boundary && !is_space_at(text, at)) return at;
    }

    if (!is_space_at(text, span.start)) return span.start;
    offset = span.start;
  }

  return 0;
}

std::size_t utf16_length(std::string_view text) { return byte_to_utf16(text, text.size()); }

std::size_t utf16_to_byte(std::string_view text, std::size_t units) {
  std::size_t at = 0;

  while (at < text.size()) {
    const CodePoint point = decode(text, at);
    const std::size_t taken = point.value >= kFirstAstral ? 2 : 1;

    if (taken > units) return at;
    units -= taken;
    at += point.length;
  }

  return at;
}

std::size_t byte_to_utf16(std::string_view text, std::size_t offset) {
  offset = std::min(offset, text.size());
  std::size_t units = 0;

  for (std::size_t at = 0; at < offset;) {
    const CodePoint point = decode(text, at);

    at += point.length;

    if (at <= offset) units += point.value >= kFirstAstral ? 2 : 1;
  }

  return units;
}

}  // namespace scx::text
