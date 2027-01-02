#include "text_spec.h"

#include <array>
#include <cmath>

#include "scx/core/nth.h"
#include "scx/tree/schema_info.h"

namespace scx::tree {

namespace {

constexpr std::array kWraps{text::Wrap::kWrap, text::Wrap::kNone};

constexpr std::array kAligns{
    text::Align::kStart, text::Align::kEnd,    text::Align::kLeft,
    text::Align::kRight, text::Align::kCenter,
};

constexpr std::array kOverflows{text::Overflow::kClip, text::Overflow::kEllipsis};

constexpr std::array kDirections{
    text::Direction::kAuto,
    text::Direction::kLtr,
    text::Direction::kRtl,
};

static_assert(kWraps.size() == kTextWrapNames.size());

static_assert(kAligns.size() == kTextAlignNames.size());

static_assert(kOverflows.size() == kTextOverflowNames.size());

static_assert(kDirections.size() == kDirectionNames.size());

/** The whole pixels that hold a box, as a line's width is rounded up: a box as wide as its text has
 * no room left over and none missing. */
std::int32_t box_pixels(float width) {
  constexpr float kTolerance = 1.0F / 64.0F;
  const float pixels = std::ceil(width - kTolerance);

  if (!(pixels > 0)) return 0;

  return pixels < static_cast<float>(text::kNoWidth) ? static_cast<std::int32_t>(pixels)
                                                     : text::kNoWidth;
}

/** The room is left out where it changes nothing, so a label has one layout at any width. */
bool room_is_unused(const TextLines& lines, text::Wrap wrap, text::Overflow overflow,
                    std::uint32_t max_lines) {
  if (overflow == text::Overflow::kClip) return lines.fits || wrap == text::Wrap::kNone;

  // An ellipsis after the last of max_lines needs room even if every line fits.
  return lines.fits && max_lines == 0;
}

}  // namespace

text::TextStyle text_style(const PropStore& props, float unit) {
  return {
      .size_units = text::size_units(props.f32(PropId::kFontSize) * unit),
      .weight = props.f32(PropId::kFontWeight),
      .direction = nth(kDirections, props.u32(PropId::kDirection)),
  };
}

float text_line_height(const PropStore& props, const text::FontEngine& font, float unit) {
  if (props.has(PropId::kLineHeight)) {
    const float set = props.f32(PropId::kLineHeight);

    if (set > 0) return set * unit;
  }

  return font.line_height(props.f32(PropId::kFontSize) * unit,
                          static_cast<std::uint32_t>(props.f32(PropId::kFontWeight)));
}

std::int32_t room_units(float width) {
  constexpr float kUnitsPerPoint = 64.0F;

  if (std::isnan(width)) return text::kNoWidth;
  // One unit more than fits whole: a text's own width, back from Yoga's sums of floats, holds it.
  const float units = std::floor(width * kUnitsPerPoint) + 1.0F;

  if (!(units > 0)) return 0;

  return units < static_cast<float>(text::kNoWidth) ? static_cast<std::int32_t>(units)
                                                    : text::kNoWidth;
}

text::LineSpec text_lines(const PropStore& props, const TextLines& lines, const TextScale& scale,
                          float line_height) {
  const text::Wrap wrap = nth(kWraps, props.u32(PropId::kTextWrap));
  const text::Overflow overflow = nth(kOverflows, props.u32(PropId::kTextOverflow));
  const std::uint32_t max_lines = props.u32(PropId::kMaxLines);

  const bool roomless = room_is_unused(lines, wrap, overflow, max_lines);

  text::Align align = nth(kAligns, props.u32(PropId::kTextAlign));

  // The box is left out when lines start at the left whatever it is.
  if (align == text::Align::kLeft && !lines.has_rtl) align = text::Align::kStart;
  const bool needs_box = align != text::Align::kStart || lines.has_rtl;

  // With a box and no size to break at, lines would be broken to fit the box.
  const bool own_size = roomless && !needs_box;

  return {
      .width_px = needs_box ? box_pixels(lines.width * scale.across) : text::kNoWidth,
      .line_height_px = line_height,
      .max_lines = max_lines,
      .wrap = wrap,
      .align = align,
      .overflow = overflow,
      .break_size_units = own_size ? 0 : text_style(props, 1).size_units,
      .break_width_units = roomless ? text::kNoWidth : lines.room_units,
  };
}

}  // namespace scx::tree
