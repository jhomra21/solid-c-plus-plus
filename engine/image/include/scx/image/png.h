#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <span>
#include <string>

#include "scx/core/geometry.h"

namespace scx::image {

/**
 * Writes tightly packed RGBA8 rows (size.width * size.height * 4 bytes) as a PNG, creating missing
 * parent directories. The error string says what failed.
 */
std::expected<void, std::string> write_png(const std::filesystem::path& path, PixelSize size,
                                           std::span<const std::uint8_t> rgba);

}  // namespace scx::image
