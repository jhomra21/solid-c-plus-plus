#pragma once

#include <cstdint>

namespace scx::text {

/**
 * A node's shortcut to the cache entry that holds its shaped line. It is valid while `epoch` is the
 * engine's text epoch and `size_units` is the pixel size (26.6 units) being asked for. The owner
 * resets it to {} whenever the node's text, font size or font weight change.
 */
struct TextRef {
  std::uint64_t id = 0;
  std::uint32_t epoch = 0;
  std::uint32_t size_units = 0;
};

}  // namespace scx::text
