#pragma once

#include <array>
#include <charconv>
#include <string>

namespace scx::text_lab {

/** The shortest digits that read back as the same number, so two runs compare bit for bit. */
template <typename Number>
std::string digits(Number value) {
  std::array<char, 64> buffer{};
  const auto end = std::to_chars(buffer.data(), buffer.data() + buffer.size(), value).ptr;

  return {buffer.data(), end};
}

template <typename Items, typename Print>
std::string list_of(const Items& items, Print print) {
  std::string out = "[";

  for (const auto& item : items) {
    if (out.size() > 1) out += ',';
    out += print(item);
  }

  return out + "]";
}

}  // namespace scx::text_lab
