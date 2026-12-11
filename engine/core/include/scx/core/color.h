#pragma once

#include <algorithm>
#include <cmath>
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

inline std::uint32_t color_byte(float channel) {
  return static_cast<std::uint32_t>(std::lround(std::clamp(channel, 0.0F, 1.0F) * 255.0F));
}

/** The 0xRRGGBBAA word the op buffer carries for a color. */
inline std::uint32_t pack_rgba8(const Color& color) {
  return (color_byte(color.r) << 24U) | (color_byte(color.g) << 16U) | (color_byte(color.b) << 8U) |
         color_byte(color.a);
}

constexpr Color unpack_rgba8(std::uint32_t packed) {
  return Color{
      .r = static_cast<float>((packed >> 24U) & 0xFFU) / 255.0F,
      .g = static_cast<float>((packed >> 16U) & 0xFFU) / 255.0F,
      .b = static_cast<float>((packed >> 8U) & 0xFFU) / 255.0F,
      .a = static_cast<float>(packed & 0xFFU) / 255.0F,
  };
}

}  // namespace scx
