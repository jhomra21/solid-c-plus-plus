#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <span>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/text/font_engine.h"
#include "scx/text/limits.h"

namespace scx::text {

struct LayoutEntry;

/** A font family. The engine has one family today, `kDefaultFamily`. */
enum class FamilyId : std::uint16_t {};

inline constexpr FamilyId kDefaultFamily{};

enum class Direction : std::uint8_t { kAuto, kLtr, kRtl };

enum class Wrap : std::uint8_t { kWrap, kNone };

enum class Align : std::uint8_t { kStart, kEnd, kLeft, kRight, kCenter };

enum class Overflow : std::uint8_t {
  kClip,
  /**
   * The ellipsis is at the end edge of the line by the paragraph's direction. It is always whole,
   * so in a box narrower than it the line, and the measured width, are wider than the box.
   */
  kEllipsis,
};

/** What shaping depends on. Part of the shape cache key. */
struct TextStyle {
  FamilyId family = kDefaultFamily;
  /** Pixel size in 26.6 units, as in `TextRef`. */
  std::int32_t size_units = 0;
  float weight = 400;
  Direction direction = Direction::kAuto;

  bool operator==(const TextStyle&) const = default;
};

/** What line breaking depends on. Part of the line cache key. Lengths are in device pixels. */
struct LineSpec {
  /** The box lines are aligned in and, without `break_size_units`, broken to fit. `kNoWidth` gives
   * one line per paragraph. */
  std::int32_t width_px = kNoWidth;
  /** Need not be whole: each line's top is rounded by itself, so the error does not add up. 0 is
   * the ascent plus the descent of the primary face, rounded. */
  float line_height_px = 0;
  /** 0 is no cap. */
  std::uint32_t max_lines = 0;
  Wrap wrap = Wrap::kWrap;
  Align align = Align::kStart;
  Overflow overflow = Overflow::kClip;
  /**
   * Not 0: lines end where they would if the text had this size, in 26.6 units, and
   * `break_width_units` of room. So a text measured at one size and painted at another, for a
   * display scale, has the same lines in both, which the rounding of advances does not give by
   * itself.
   */
  std::int32_t break_size_units = 0;
  /** In 26.6 units at that size. */
  std::int32_t break_width_units = kNoWidth;

  bool operator==(const LineSpec&) const = default;
};

/** One line of a layout. Pixels are relative to the layout's origin. */
struct Line {
  /** Byte range in the text. `end` is after trailing white space and the line's hard break. */
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  /** Where the line's pen starts. White space that hangs on the left is left of it. */
  std::int32_t x = 0;
  std::int32_t top = 0;
  std::int32_t baseline = 0;
  /** Without trailing white space when the text wraps. */
  std::int32_t width = 0;
  /** The line's runs, in visual order. */
  std::uint32_t first_run = 0;
  std::uint32_t run_count = 0;
  /** The base direction of the line's paragraph. */
  bool rtl = false;
  /** Text after this line, or the end of its own text, was left out. */
  bool truncated = false;
};

static_assert(sizeof(Line) == 36, "a layout has one Line per line of text");

/** The side of an offset that is meant where the text before it and after it are apart. */
enum class Affinity : std::uint8_t {
  /** The end of the cluster before the offset. */
  kUpstream,
  /** The start of the cluster after it. */
  kDownstream,
};

/** A place in the text. At a line wrap and where the direction changes, the affinity says which of
 * the two places on the screen it is. */
struct Caret {
  /** Of a byte, at a grapheme cluster boundary. */
  std::uint32_t offset = 0;
  Affinity affinity = Affinity::kDownstream;

  bool operator==(const Caret&) const = default;
};

/** A place on a line a caret can be. */
struct CaretStop {
  std::uint32_t offset = 0;
  Affinity affinity = Affinity::kDownstream;
  /** From the layout's origin. */
  std::int32_t x = 0;
};

static_assert(sizeof(CaretStop) == 12, "a long line has one CaretStop per cluster");

/** How far ink goes past its own line on each side, at most, in whole pixels. */
struct LineOverhang {
  std::int32_t left = 0;
  std::int32_t up = 0;
  std::int32_t right = 0;
  std::int32_t down = 0;
};

/** What a caller that keeps its own record of a text needs to know of its lines. */
struct TextMeasure {
  std::uint32_t lines = 0;
  /** As `Layout` has them. */
  std::int32_t widest_units = 0;
  LineOverhang overhang;
  bool has_rtl = false;
};

/** A pixel size in the 26.6 units of `TextStyle`. */
inline std::int32_t size_units(float pixel_size) {
  constexpr float kUnitsPerPixel = 64.0F;

  // The comparison is false for a NaN.
  if (!(pixel_size > 0)) return 0;

  return static_cast<std::int32_t>(
      std::lround(std::min(pixel_size * kUnitsPerPixel, static_cast<float>(kMaxSizeUnits))));
}

/** One laid-out text: read-only, owned by the cache, valid until the next begin_frame. */
class Layout {
 public:
  explicit Layout(LayoutEntry& entry) : entry_(&entry) {}
  Layout(const Layout&) = delete;
  Layout& operator=(const Layout&) = delete;
  Layout(Layout&&) = delete;
  Layout& operator=(Layout&&) = delete;
  ~Layout() = default;

  /** The widest line and the height of all lines. */
  PixelSize size() const;

  /** The width of the widest line in 26.6 units, not rounded up to whole pixels as in `size`. */
  std::int32_t widest_units() const;

  /** What a line's ink can add to its own box, wherever it is aligned. */
  LineOverhang overhang() const;

  /** Some line's paragraph goes from right to left. */
  bool has_rtl() const;

  /** Holds every pixel a glyph of the layout can cover, for culling and damage. */
  PixelRect ink_bounds() const;

  std::span<const Line> lines() const;

  /**
   * The glyphs of one of this layout's lines, put in the atlas if they are not there. Their
   * positions are relative to the line's `x` and `baseline`. A glyph larger than the atlas is left
   * out, and so is one that does not fit after `begin_retry`. As with `shape`, a full atlas is
   * emptied before that, and `atlas_reset_since_frame` then says the frame has to be made again.
   */
  std::span<const PlacedGlyph> glyphs(const Line& line) const;

  /** The same for the line of a layout that has one, if they are there. Else, and when it has none,
   * nothing: ask `glyphs`. It saves a look at `lines`. */
  std::span<const PlacedGlyph> ready_glyphs() const;

  /**
   * Every place on one of this layout's lines that a caret can be, from left to right: the edges of
   * the grapheme clusters. One edge between two clusters is one stop, downstream. Where the
   * direction changes, an offset has a stop on each side, and the affinity tells them apart. Good
   * until the next call on the engine. Costs a walk over the line, as do the functions below.
   */
  std::span<const CaretStop> stops(const Line& line) const;

  /** The caret nearest to a point: on the line at `y`, or the first or last one, by `x`. */
  Caret hit(std::int32_t x, std::int32_t y) const;

  /**
   * One pixel wide, at the left edge of the caret's place, and as high as a line. An offset inside
   * a cluster counts as the cluster's start, and one in text that is left out as the end of what is
   * shown.
   */
  PixelRect caret_rect(Caret caret) const;

  /**
   * Appends the boxes of the text between two byte offsets, in either order: for each line one for
   * each stretch that is together on the screen. A line without visible text has none.
   */
  void selection_rects(std::uint32_t from, std::uint32_t to, std::vector<PixelRect>& out) const;

  /**
   * The index of the line a caret is on. At a wrap the upstream one is at the end of the line
   * before it; after a hard break there is no such place.
   */
  std::uint32_t line_of(Caret caret) const;

  /** Some of the text is not in the layout: lines past the cap, an ellipsis, or the byte limit. */
  bool truncated() const;

 private:
  LayoutEntry* entry_;
};

}  // namespace scx::text