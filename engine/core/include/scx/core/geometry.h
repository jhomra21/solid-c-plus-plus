#pragma once

#include <cstdint>

namespace scx {

/** A size in device pixels. */
struct PixelSize {
  std::uint32_t width = 0;
  std::uint32_t height = 0;

  bool operator==(const PixelSize&) const = default;
};

/** A rectangle: origin and extent in the unit of the context, logical points or device pixels. */
struct Rect {
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
};

}  // namespace scx
