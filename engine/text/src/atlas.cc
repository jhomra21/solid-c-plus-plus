#include "atlas.h"

#include <algorithm>

namespace scx::text {

namespace {

/** One empty pixel around every glyph keeps linear filtering from bleeding neighbours together. */
constexpr std::uint32_t kPadding = 1;

}  // namespace

Atlas::Atlas(std::uint32_t side)
    : side_(side), pixels_(static_cast<std::size_t>(side) * side, std::uint8_t{0}) {}

std::optional<AtlasSlot> Atlas::add(std::uint32_t width, std::uint32_t height, std::uint32_t pitch,
                                    std::span<const std::uint8_t> bitmap) {
  const std::uint32_t padded_width = width + kPadding;
  const std::uint32_t padded_height = height + kPadding;

  if (padded_width > side_ || padded_height > side_) return std::nullopt;

  if (cursor_x_ + padded_width > side_) {
    cursor_x_ = 0;
    cursor_y_ += row_height_;
    row_height_ = 0;
  }

  if (cursor_y_ + padded_height > side_) return std::nullopt;
  const AtlasSlot slot{.x = cursor_x_, .y = cursor_y_};

  for (std::uint32_t row = 0; row < height; ++row) {
    const auto source = bitmap.subspan(static_cast<std::size_t>(row) * pitch, width);
    const std::size_t target = (static_cast<std::size_t>(slot.y + row) * side_) + slot.x;

    std::ranges::copy(source, pixels_.begin() + static_cast<std::ptrdiff_t>(target));
  }

  cursor_x_ += padded_width;
  row_height_ = std::max(row_height_, padded_height);
  ++version_;

  return slot;
}

void Atlas::reset() {
  std::ranges::fill(pixels_, std::uint8_t{0});
  cursor_x_ = 0;
  cursor_y_ = 0;
  row_height_ = 0;
  ++version_;
}

}  // namespace scx::text
