#pragma once

#include <cstdint>
#include <optional>
#include <span>
#include <vector>

#include "scx/core/geometry.h"

namespace scx::text {

struct AtlasSlot {
  std::uint32_t x = 0;
  std::uint32_t y = 0;
};

/** A single-channel bitmap with a shelf packer: rows of glyphs, left to right, top to bottom. */
class Atlas {
 public:
  explicit Atlas(std::uint32_t side);

  /** Copies a width x height bitmap with `pitch` bytes per row. Empty when the atlas is full. */
  std::optional<AtlasSlot> add(std::uint32_t width, std::uint32_t height, std::uint32_t pitch,
                               std::span<const std::uint8_t> bitmap);

  /** Empties the atlas. `version` moves on, so a GPU copy refreshes. */
  void reset();

  PixelSize size() const { return {.width = side_, .height = side_}; }
  std::span<const std::uint8_t> pixels() const { return pixels_; }
  std::uint64_t version() const { return version_; }

 private:
  std::uint32_t side_;
  std::uint32_t cursor_x_ = 0;
  std::uint32_t cursor_y_ = 0;
  std::uint32_t row_height_ = 0;
  std::uint64_t version_ = 0;
  std::vector<std::uint8_t> pixels_;
};

}  // namespace scx::text
