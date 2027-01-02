#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>

namespace scx::text {

/** The width of a line that is never broken to fit. */
inline constexpr std::int32_t kNoWidth = std::numeric_limits<std::int32_t>::max();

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

/**
 * A node's shortcut to the cache entry that holds its layout, so a lookup need not hash the text.
 * The entry still has to be for the text, style and lines asked for: a ref never gives another
 * text's layout, and one whose entry is gone costs a normal lookup.
 */
struct LayoutRef {
  std::uint64_t id = 0;
  std::size_t hash = 0;
};

}  // namespace scx::text
