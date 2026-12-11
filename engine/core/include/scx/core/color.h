#pragma once

#include <cstdint>

namespace scx {

/**
 * A color with straight (non-premultiplied) alpha. The channels are sRGB-encoded values in [0, 1].
 * The renderer blends in this encoded space, so a fill of #3b82f6 reaches the framebuffer as the
 * bytes 0x3b, 0x82, 0xf6.
 */
struct Color {
  float r = 0;
  float g = 0;
  float b = 0;
  float a = 1;
};

/** A color from 0xRRGGBB. */
constexpr Color rgb(std::uint32_t hex) {
  return Color{
      .r = static_cast<float>((hex >> 16U) & 0xFFU) / 255.0F,
      .g = static_cast<float>((hex >> 8U) & 0xFFU) / 255.0F,
      .b = static_cast<float>(hex & 0xFFU) / 255.0F,
      .a = 1.0F,
  };
}

}  // namespace scx
