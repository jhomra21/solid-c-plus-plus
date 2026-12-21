#pragma once

#include <cstdint>
#include <span>
#include <string>

namespace scx::image {

/** The SHA-256 (FIPS 180-4) of the bytes, as 64 lower-case hex digits. The tear tests hash raw
 * frames with it, so a snapshot can be compared as a string. */
std::string sha256_hex(std::span<const std::uint8_t> bytes);

}  // namespace scx::image
