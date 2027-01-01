#include "unicode.h"

#include <algorithm>
#include <array>

#include "scx/core/nth.h"
#include "scx/core/planted.h"

namespace scx::text {

namespace {

struct PointRange {
  char32_t first;
  char32_t last;
};

constexpr auto kEmojiPresentation = std::to_array<PointRange>({
#include "emoji_data.inc"
});

/** Default_Ignorable_Code_Point of DerivedCoreProperties.txt, Unicode 18.0.0. */
constexpr auto kDefaultIgnorable = std::to_array<PointRange>({
    {.first = 0x00AD, .last = 0x00AD},
    {.first = 0x034F, .last = 0x034F},
    {.first = 0x061C, .last = 0x061C},
    {.first = 0x115F, .last = 0x1160},
    {.first = 0x17B4, .last = 0x17B5},
    {.first = 0x180B, .last = 0x180F},
    {.first = 0x200B, .last = 0x200F},
    {.first = 0x202A, .last = 0x202E},
    {.first = 0x2060, .last = 0x206F},
    {.first = 0x3164, .last = 0x3164},
    {.first = 0xFE00, .last = 0xFE0F},
    {.first = 0xFEFF, .last = 0xFEFF},
    {.first = 0xFFA0, .last = 0xFFA0},
    {.first = 0xFFF0, .last = 0xFFF8},
    {.first = 0x1BCA0, .last = 0x1BCA3},
    {.first = 0x1D173, .last = 0x1D17A},
    {.first = 0xE0000, .last = 0xE0FFF},
});

/** White_Space without the hard breaks and the spaces that forbid a break (00A0, 2007, 202F). */
constexpr auto kHangingSpace = std::to_array<PointRange>({
    {.first = 0x0009, .last = 0x0009},
    {.first = 0x0020, .last = 0x0020},
    {.first = 0x1680, .last = 0x1680},
    {.first = 0x2000, .last = 0x2006},
    {.first = 0x2008, .last = 0x200A},
    {.first = 0x205F, .last = 0x205F},
    {.first = 0x3000, .last = 0x3000},
});

template <typename Ranges>
bool contains(const Ranges& ranges, char32_t point) {
  const auto after = std::ranges::upper_bound(ranges, point, {}, &PointRange::first);

  return after != ranges.begin() && point <= std::prev(after)->last;
}

std::uint8_t byte_at(std::string_view text, std::size_t at) {
  return at < text.size() ? static_cast<std::uint8_t>(nth(text, at)) : std::uint8_t{0};
}

bool is_continuation(std::uint8_t byte) { return (byte & 0xC0U) == 0x80U; }

std::uint32_t length_of(std::uint8_t lead) {
  if (lead < 0xC0U) return 1;

  if (lead < 0xE0U) return 2;

  return lead < 0xF0U ? 3 : 4;
}

/** U+2028 or U+2029. */
bool is_separator_at(std::string_view text, std::size_t at) {
  const std::uint8_t last = byte_at(text, at + 2);

  return byte_at(text, at) == 0xE2U && byte_at(text, at + 1) == 0x80U &&
         (last == 0xA8U || last == 0xA9U);
}

}  // namespace

CodePoint decode(std::string_view text, std::size_t at) {
  const std::uint8_t lead = byte_at(text, at);

  const auto length = static_cast<std::uint32_t>(
      std::min<std::size_t>(length_of(lead), text.size() - std::min(at, text.size())));

  if (length <= 1) return {.value = lead, .length = 1};
  char32_t value = lead & (0xFFU >> (length + 1));

  for (std::uint32_t index = 1; index < length; ++index) {
    value = (value << 6U) | (byte_at(text, at + index) & 0x3FU);
  }

  return {.value = value, .length = length};
}

std::size_t code_point_start(std::string_view text, std::size_t at) {
  if (at >= text.size()) return at;

  while (at > 0 && is_continuation(byte_at(text, at))) --at;

  return at;
}

bool is_hanging_space(char32_t point) { return contains(kHangingSpace, point); }

bool is_default_ignorable(char32_t point) { return contains(kDefaultIgnorable, point); }

bool is_emoji_presentation(char32_t point) { return contains(kEmojiPresentation, point); }

std::size_t hard_break_length(std::string_view text, std::size_t at) {
  const std::uint8_t lead = byte_at(text, at);

  if (lead == '\r') return byte_at(text, at + 1) == '\n' ? 2 : 1;

  if (lead >= '\n' && lead < '\r') return 1;

  if (lead == 0xC2U) return byte_at(text, at + 1) == 0x85U ? 2 : 0;

  return is_separator_at(text, at) ? 3 : 0;
}

std::size_t hard_break_before(std::string_view text, std::size_t at) {
  // The longest first, so CR LF is found whole.
  for (std::size_t length = std::min<std::size_t>(at, 3); length > 0; --length) {
    if (hard_break_length(text, at - length) == length) return length;
  }

  return 0;
}

ParagraphSpan paragraph_at(std::string_view text, std::size_t start) {
  const bool ignores = planted::active(planted::kLinebreakIgnoresMandatory);

  for (std::size_t at = start; at < text.size() && !ignores; ++at) {
    const std::size_t length = hard_break_length(text, at);

    if (length > 0) return {.start = start, .end = at, .next = at + length, .broken = true};
  }

  return {.start = start, .end = text.size(), .next = text.size(), .broken = false};
}

}  // namespace scx::text