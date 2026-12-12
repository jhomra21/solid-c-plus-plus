#include "jsc_strings_mac.h"

#include <cstdint>
#include <vector>

namespace scx::js_jsc {

namespace {

constexpr std::uint32_t kReplacement = 0xFFFD;
constexpr std::uint32_t kHighSurrogateStart = 0xD800;
constexpr std::uint32_t kLowSurrogateStart = 0xDC00;
constexpr std::uint32_t kSurrogateEnd = 0xDFFF;
constexpr std::uint32_t kSupplementaryStart = 0x10000;

std::size_t utf8_length(unsigned char lead) {
  if (lead < 0x80) return 1;

  if (lead < 0xE0) return 2;

  return lead < 0xF0 ? 3 : 4;
}

/** Decodes one sequence that is_valid_utf8 already accepted. */
std::uint32_t decode_utf8(std::string_view text, std::size_t at, std::size_t length) {
  const auto lead = static_cast<unsigned char>(text.at(at));
  std::uint32_t code = length == 1 ? lead : lead & (0xFFU >> (length + 1));

  for (std::size_t index = 1; index < length; ++index) {
    code = (code << 6U) | (static_cast<unsigned char>(text.at(at + index)) & 0x3FU);
  }

  return code;
}

void append_utf16(std::u16string& out, std::uint32_t code) {
  if (code < kSupplementaryStart) {
    out += static_cast<char16_t>(code);

    return;
  }

  const std::uint32_t offset = code - kSupplementaryStart;

  out += static_cast<char16_t>(kHighSurrogateStart + (offset >> 10U));
  out += static_cast<char16_t>(kLowSurrogateStart + (offset & 0x3FFU));
}

void append_utf8(std::string& out, std::uint32_t code) {
  if (code < 0x80) {
    out += static_cast<char>(code);
  } else if (code < 0x800) {
    out += static_cast<char>(0xC0U | (code >> 6U));
    out += static_cast<char>(0x80U | (code & 0x3FU));
  } else if (code < kSupplementaryStart) {
    out += static_cast<char>(0xE0U | (code >> 12U));
    out += static_cast<char>(0x80U | ((code >> 6U) & 0x3FU));
    out += static_cast<char>(0x80U | (code & 0x3FU));
  } else {
    out += static_cast<char>(0xF0U | (code >> 18U));
    out += static_cast<char>(0x80U | ((code >> 12U) & 0x3FU));
    out += static_cast<char>(0x80U | ((code >> 6U) & 0x3FU));
    out += static_cast<char>(0x80U | (code & 0x3FU));
  }
}

bool is_high_surrogate(std::uint32_t unit) {
  return unit >= kHighSurrogateStart && unit < kLowSurrogateStart;
}

bool is_low_surrogate(std::uint32_t unit) {
  return unit >= kLowSurrogateStart && unit <= kSurrogateEnd;
}

}  // namespace

std::u16string utf8_to_utf16(std::string_view valid_utf8) {
  std::u16string out;

  out.reserve(valid_utf8.size());

  for (std::size_t at = 0; at < valid_utf8.size();) {
    const std::size_t length = utf8_length(static_cast<unsigned char>(valid_utf8.at(at)));

    append_utf16(out, decode_utf8(valid_utf8, at, length));
    at += length;
  }

  return out;
}

std::string utf16_to_utf8(std::u16string_view utf16) {
  std::string out;

  out.reserve(utf16.size());

  for (std::size_t at = 0; at < utf16.size(); ++at) {
    const std::uint32_t unit = utf16.at(at);

    if (is_high_surrogate(unit) && at + 1 < utf16.size() &&
        is_low_surrogate(static_cast<std::uint32_t>(utf16.at(at + 1)))) {
      const std::uint32_t high = unit - kHighSurrogateStart;
      const std::uint32_t low = static_cast<std::uint32_t>(utf16.at(at + 1)) - kLowSurrogateStart;

      append_utf8(out, kSupplementaryStart + (high << 10U) + low);
      ++at;
    } else if (is_high_surrogate(unit) || is_low_surrogate(unit)) {
      append_utf8(out, kReplacement);
    } else {
      append_utf8(out, unit);
    }
  }

  return out;
}

js::Result<JSStringRef> make_js_string(std::string_view utf8) {
  if (!js::is_valid_utf8(utf8)) {
    return std::unexpected(js::Error{.message = "a string given to JS is not valid UTF-8"});
  }

  const std::u16string units = utf8_to_utf16(utf8);
  const std::vector<JSChar> chars(units.begin(), units.end());

  return JSStringCreateWithCharacters(chars.data(), chars.size());
}

std::string to_utf8(JSStringRef string) {
  const JSChar* chars = JSStringGetCharactersPtr(string);

  if (chars == nullptr) return "";
  const std::u16string units(chars, chars + JSStringGetLength(string));

  return utf16_to_utf8(units);
}

}  // namespace scx::js_jsc
