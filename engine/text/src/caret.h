#pragma once

#include <cstdint>
#include <span>
#include <vector>

#include "line_break.h"
#include "scx/core/geometry.h"
#include "scx/text/paragraph.h"
#include "shape.h"

namespace scx::text {

struct LayoutEntry;

/** The place of one grapheme cluster on a line. Offsets are the text's, pixels the layout's. */
struct LineCell {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  std::int32_t left = 0;
  std::int32_t right = 0;
  bool rtl = false;
};

/**
 * The clusters of a line from left to right. A ligature is divided evenly among its clusters.
 * `text_start` is where the paragraph starts in the text.
 */
void find_cells(const ShapedParagraph& shaped, std::span<const VisualRun> runs, const Line& line,
                std::uint32_t text_start, std::vector<LineCell>& out);

/** The caret stops of a line whose text, without its hard break, ends at `end`. */
void find_stops(std::span<const LineCell> cells, const Line& line, std::uint32_t end,
                std::vector<CaretStop>& out);

/** The stop a caret on this line is at: the last one that is not after its offset. */
const CaretStop& stop_of(std::span<const CaretStop> stops, const Caret& caret);

/** The stop nearest to `x`. Halfway, and where two stops share a place, it is the one of the right
 * cluster from that pixel on. */
const CaretStop& nearest_stop(std::span<const CaretStop> stops, std::int32_t x);

/** Appends a rectangle for each stretch of a line that is in the byte range. */
void add_selection(std::span<const LineCell> cells, std::uint32_t from, std::uint32_t to,
                   std::int32_t top, std::int32_t height, std::vector<PixelRect>& out);

/** The index of the line a caret is on, for any offset. */
std::uint32_t caret_line(const LayoutEntry& entry, const Caret& caret);

}  // namespace scx::text
