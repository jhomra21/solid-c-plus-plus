#pragma once

#include <cstdint>
#include <limits>
#include <span>

#include "scx/core/geometry.h"
#include "scx/text/font_engine.h"

namespace scx::text {

struct LayoutEntry;

/** A font family. The engine has one family today, `kDefaultFamily`. */
enum class FamilyId : std::uint16_t {};

inline constexpr FamilyId kDefaultFamily{};

/** The width of a line that is never broken to fit. */
inline constexpr std::int32_t kNoWidth = std::numeric_limits<std::int32_t>::max();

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
  /** `kNoWidth` gives one line per paragraph. */
  std::int32_t width_px = kNoWidth;
  /** 0 is the ascent plus the descent of the primary face. */
  std::int32_t line_height_px = 0;
  /** 0 is no cap. */
  std::uint32_t max_lines = 0;
  Wrap wrap = Wrap::kWrap;
  Align align = Align::kStart;
  Overflow overflow = Overflow::kClip;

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

/** One laid-out text: read-only, owned by the cache, valid until the next begin_frame. */
class Layout {
 public:
  explicit Layout(const LayoutEntry& entry) : entry_(&entry) {}
  Layout(const Layout&) = delete;
  Layout& operator=(const Layout&) = delete;
  Layout(Layout&&) = delete;
  Layout& operator=(Layout&&) = delete;
  ~Layout() = default;

  /** The widest line and the height of all lines. */
  PixelSize size() const;

  /** Holds every pixel a glyph of the layout can cover, for culling and damage. */
  PixelRect ink_bounds() const;

  std::span<const Line> lines() const;

  /**
   * The glyphs of one of this layout's lines, put in the atlas if they are not there. Their
   * positions are relative to the line's `x` and `baseline`. A glyph larger than the atlas is left
   * out, and so is one that does not fit after `begin_retry`. As with `shape`, a full atlas is
   * emptied before that, and `atlas_reset_since_frame` then says the frame has to be made again.
   */
  std::span<const GlyphQuad> glyphs(const Line& line) const;

  /** Some of the text is not in the layout: lines past the cap, an ellipsis, or the byte limit. */
  bool truncated() const;

 private:
  const LayoutEntry* entry_;
};

}  // namespace scx::text