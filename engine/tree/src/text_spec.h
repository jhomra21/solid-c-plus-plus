#pragma once

#include <cstdint>

#include "scx/text/font_engine.h"
#include "scx/text/paragraph.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** Device pixels per logical point for one text: of its letters and line heights, and of the width
 * of its box. They differ under a scale that is not the same on both axes. */
struct TextScale {
  float unit = 1;
  float across = 1;
};

/** A text element's style at a scale. */
text::TextStyle text_style(const PropStore& props, float unit);

/** The height of its lines at a scale, not rounded. */
float text_line_height(const PropStore& props, const text::FontEngine& font, float unit);

/**
 * The room a width in points gives a line, in 1/64 point (plans/phase-3-design.md, 4.1.6).
 * `kNoWidth` for a width that is not given, and for one that no line can fill.
 */
std::int32_t room_units(float width);

/**
 * The lines of a text whose size layout knows (`lines`), at the scale it is painted at. Layout
 * measures with the same function at scale 1, so the lines are the same at every scale.
 */
text::LineSpec text_lines(const PropStore& props, const TextLines& lines, const TextScale& scale,
                          float line_height);

}  // namespace scx::tree
