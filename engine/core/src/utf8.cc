#include "scx/core/utf8.h"

#include <array>
#include <cstddef>
#include <cstdint>

#include "scx/core/nth.h"

namespace scx {

namespace {

std::size_t sequence_length(unsigned char lead) {
  if (lead < 0x80) return 1;

  if (lead >= 0xC2 && lead <= 0xDF) return 2;

  if (lead >= 0xE0 && lead <= 0xEF) return 3;

  return lead >= 0xF0 && lead <= 0xF4 ? 4 : 0;
}

bool valid_sequence(std::string_view sequence) {
  constexpr std::array<std::uint32_t, 5> kMinimum{0, 0, 0x80, 0x800, 0x10000};
  const std::size_t length = sequence.size();
  const auto lead = static_cast<unsigned char>(sequence.front());
  std::uint32_t code = length == 1 ? lead : lead & (0xFFU >> (length + 1));

  for (std::size_t index = 1; index < length; ++index) {
    const auto next = static_cast<unsigned char>(nth(sequence, index));

    if ((next & 0xC0U) != 0x80U) return false;
    code = (code << 6U) | (next & 0x3FU);
  }

  const bool surrogate = code >= 0xD800 && code <= 0xDFFF;

  return code >= nth(kMinimum, length) && code <= 0x10FFFF && !surrogate;
}

}  // namespace

bool is_valid_utf8(std::string_view text) {
  std::size_t at = 0;

  while (at < text.size()) {
    const std::size_t length = sequence_length(static_cast<unsigned char>(nth(text, at)));

    if (length == 0 || at + length > text.size()) return false;

    if (!valid_sequence(text.substr(at, length))) return false;
    at += length;
  }

  return true;
}

}  // namespace scx
