#include "clean.h"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

#include "scx/core/nth.h"

namespace scx::edit {

namespace {

constexpr std::string_view kReplacement = "\xEF\xBF\xBD";
constexpr char32_t kNextLine = 0x85;
constexpr char32_t kLineSeparator = 0x2028;
constexpr char32_t kParagraphSeparator = 0x2029;
constexpr char32_t kFirstPrintable = 0x20;
constexpr char32_t kDelete = 0x7F;

/** One code point, or the bytes one U+FFFD stands for. */
struct Unit {
  std::size_t length = 1;
  char32_t code = 0;
  bool valid = false;
};

/** First bytes of a sequence: how many bytes follow, the bounds of the first of these, and the bits
 * of the lead that count. The bounds leave out overlong forms, surrogates and what is past
 * U+10FFFF. */
struct Lead {
  std::uint8_t first = 0;
  std::uint8_t last = 0;
  std::uint8_t following = 0;
  std::uint8_t low = 0;
  std::uint8_t high = 0;
  std::uint8_t bits = 0;
};

constexpr std::uint8_t kLow = 0x80;
constexpr std::uint8_t kHigh = 0xBF;

constexpr auto kLeads = std::to_array<Lead>({
    {.first = 0xC2, .last = 0xDF, .following = 1, .low = kLow, .high = kHigh, .bits = 0x1F},
    {.first = 0xE0, .last = 0xE0, .following = 2, .low = 0xA0, .high = kHigh, .bits = 0x0F},
    {.first = 0xE1, .last = 0xEC, .following = 2, .low = kLow, .high = kHigh, .bits = 0x0F},
    {.first = 0xED, .last = 0xED, .following = 2, .low = kLow, .high = 0x9F, .bits = 0x0F},
    {.first = 0xEE, .last = 0xEF, .following = 2, .low = kLow, .high = kHigh, .bits = 0x0F},
    {.first = 0xF0, .last = 0xF0, .following = 3, .low = 0x90, .high = kHigh, .bits = 0x07},
    {.first = 0xF1, .last = 0xF3, .following = 3, .low = kLow, .high = kHigh, .bits = 0x07},
    {.first = 0xF4, .last = 0xF4, .following = 3, .low = kLow, .high = 0x8F, .bits = 0x07},
});

Unit unit_at(std::string_view text, std::size_t at) {
  constexpr unsigned kContinuationBits = 6;
  constexpr unsigned kContinuationMask = 0x3F;
  const auto first = static_cast<std::uint8_t>(nth(text, at));

  if (first < kLow) return {.code = first, .valid = true};

  const std::span leads(kLeads);

  const auto lead = std::ranges::find_if(
      leads, [first](const Lead& row) { return first >= row.first && first <= row.last; });

  if (lead == leads.end()) return {};
  char32_t code = first & lead->bits;

  for (std::size_t index = 1; index <= lead->following; ++index) {
    if (index >= text.size() - at) return {.length = index};
    const auto byte = static_cast<std::uint8_t>(nth(text, at + index));

    if (byte < (index == 1 ? lead->low : kLow) || byte > (index == 1 ? lead->high : kHigh)) {
      return {.length = index};
    }

    code = (code << kContinuationBits) | (byte & kContinuationMask);
  }

  return {.length = std::size_t{1} + lead->following, .code = code, .valid = true};
}

bool is_break(char32_t code) {
  return code == '\n' || code == '\r' || code == kNextLine || code == kLineSeparator ||
         code == kParagraphSeparator;
}

bool is_dropped(char32_t code) {
  return (code < kFirstPrintable && code != '\t') || code == kDelete;
}

}  // namespace

std::string clean_text(std::string_view text, bool multiline) {
  std::string clean;
  bool after_return = false;

  clean.reserve(text.size());

  for (std::size_t at = 0; at < text.size();) {
    const Unit unit = unit_at(text, at);

    if (!unit.valid) {
      clean += kReplacement;
    } else if (is_break(unit.code)) {
      if (unit.code != '\n' || !after_return) clean += multiline ? '\n' : ' ';
    } else if (!is_dropped(unit.code)) {
      clean += text.substr(at, unit.length);
    }

    after_return = unit.valid && unit.code == '\r';
    at += unit.length;
  }

  return clean;
}

}  // namespace scx::edit
