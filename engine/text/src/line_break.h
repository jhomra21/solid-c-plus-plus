#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/text/paragraph.h"
#include "shape.h"

namespace scx::text {

/** Glyphs of one shaped run that are on one line, in visual order. */
struct VisualRun {
  /** Index into `ShapedParagraph::runs`, or `kEllipsisRun`. */
  std::uint32_t run = 0;
  /** Index into `ShapedParagraph::glyphs`. */
  std::uint32_t first_glyph = 0;
  std::uint32_t glyph_count : 31 = 0;
  /**
   * The glyphs are on the line from the last to the first. White space at the end of a line has the
   * direction of the paragraph (L1 of UAX #9) and may be shaped in the other one.
   */
  std::uint32_t reversed : 1 = 0;
  /** The pen where the run starts, in 26.6 units from the line's `x`, within `kMaxPenPixels`. */
  std::int32_t pen = 0;
};

static_assert(sizeof(VisualRun) == 16, "a layout has at least one for each line of text");

inline constexpr std::uint32_t kEllipsisRun = 0xFFFFFFFFU;

/** What ends a line that leaves text out: U+2026, or three full stops when the face lacks it. */
struct Ellipsis {
  std::uint32_t glyph = 0;
  std::uint32_t count = 1;
  std::int32_t advance = 0;
  InkReach ink;

  std::int64_t width() const { return std::int64_t{advance} * count; }
};

inline constexpr std::uint32_t kMaxEllipsisGlyphs = 3;

/** The ellipsis of a font, at the size the font is set to. */
Ellipsis ellipsis_of(hb_font_t* font);

/** The width of a line that is never broken to fit, as `kNoWidth`. */
inline constexpr std::int64_t kNoLimit = std::numeric_limits<std::int64_t>::max();

/** What the lines of one paragraph depend on, besides its shape. Part of a cache key. */
struct ParagraphSpec {
  /** In 26.6 units at the size lines are broken at. */
  std::int64_t width_units = kNoLimit;
  /** The size lines are broken at when it is not the paragraph's own, else 0. */
  std::int32_t break_size_units = 0;
  /** 0 is no cap. */
  std::uint32_t max_lines = 0;
  Wrap wrap = Wrap::kWrap;
  Overflow overflow = Overflow::kClip;
  /** Text follows the paragraph, so a last line under the cap leaves text out. */
  bool text_follows = false;

  bool operator==(const ParagraphSpec&) const = default;
};

/**
 * The broken lines of one paragraph, before alignment. Byte offsets are the paragraph's and do not
 * count its hard break; `x`, `top` and `baseline` are 0.
 */
struct ParagraphLines {
  std::vector<Line> lines;
  /** One for each line: its ink around its own pen start and baseline. */
  std::vector<PixelRect> ink;
  std::vector<VisualRun> runs;
  std::int32_t widest_units = 0;
  bool truncated = false;

  std::size_t bytes() const;
  void clear();
};

/** A paragraph shaped at one size, and the ellipsis of that size. */
struct SizedParagraph {
  const ShapedParagraph* shape = nullptr;
  Ellipsis ellipsis;
};

/**
 * Steps 6, 7 and 9 of plans/phase-3-design.md, 4.1.1. `measured` says where lines end and `painted`
 * is what is on them; they are the same paragraph, and usually the same shape.
 * `direction_scratch` is reused.
 */
void break_paragraph(const SizedParagraph& measured, const SizedParagraph& painted,
                     std::uint32_t size, const ParagraphSpec& spec,
                     std::vector<DirectionRun>& direction_scratch, ParagraphLines& out);

/** 26.6 units as whole pixels, rounded up. */
std::int32_t ceil_pixels(std::int64_t units);

/** Rounds to the nearest pixel, halves away from zero, as std::round does. */
std::int64_t round_pixels(std::int64_t units);

/** The value, or the end of the type it is past. */
std::int32_t clamp_to_int32(std::int64_t value);

}  // namespace scx::text
