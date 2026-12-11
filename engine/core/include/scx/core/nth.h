#pragma once

#include <cstddef>
#include <iterator>
#include <stdexcept>

namespace scx {

/**
 * The element at `index` of a vector, array or span, checked: throws std::out_of_range instead of
 * reading past the end. std::span::at is C++26, so this is the one spelling for all three.
 */
template <typename Range>
constexpr auto& nth(Range& range, std::size_t index) {
  if (index >= std::size(range)) throw std::out_of_range("scx::nth: index out of range");

  return *(std::begin(range) + static_cast<std::ptrdiff_t>(index));
}

}  // namespace scx
