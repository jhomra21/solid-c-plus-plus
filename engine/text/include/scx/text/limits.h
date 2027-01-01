#pragma once

#include <cstddef>
#include <cstdint>

namespace scx::text {

/** The bytes of one text that are laid out. The rest is not shown, and `Layout::truncated` says so.
 */
inline constexpr std::size_t kMaxLayoutBytes = std::size_t{1} << 20U;

/** The bytes one shaping call is given. A longer paragraph is cut at a break opportunity. */
inline constexpr std::size_t kMaxShapeBytes = std::size_t{1} << 16U;

/** The largest pixel size, in 26.6 units: 16,384 pixels. A larger one is laid out as this one. */
inline constexpr std::int32_t kMaxSizeUnits = 16'384 * 64;

/**
 * The farthest a run of glyphs can start from the start of its line: what 32 bits of 26.6 hold. A
 * run past it starts there, so its glyphs lie over others. Only a line that is not wrapped, of
 * text in a huge size, gets there.
 */
inline constexpr std::int32_t kMaxPenPixels = 33'554'431;

/**
 * How far past the cache budget the shapes and paragraph lines one frame uses may go. Beyond it
 * the oldest of them are dropped within the frame, so one hostile text of a hundred thousand
 * short paragraphs cannot hold hundreds of megabytes. A layout handed out is never dropped.
 */
inline constexpr std::size_t kMaxFrameOverdraftBytes = std::size_t{64} << 20U;

}  // namespace scx::text