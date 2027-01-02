#include "scx/text/paragraph.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <iterator>
#include <limits>
#include <utility>

#include "layouter.h"
#include "scx/core/nth.h"
#include "scx/text/limits.h"
#include "scx/text/segment.h"
#include "unicode.h"

namespace scx::text {

namespace {

constexpr std::int64_t kUnits = 64;

/** The line's place in the layout for its own lines and for one glyph's ink. */
struct LineMetrics {
  double height = 0;
  std::int32_t baseline = 0;
};

std::int64_t round_ratio(std::int64_t value, std::int64_t divisor) {
  const std::int64_t half = divisor / 2;

  return value >= 0 ? (value + half) / divisor : -((-value + half) / divisor);
}

std::int32_t rounded(double value) {
  constexpr double kMost = std::numeric_limits<std::int32_t>::max();

  return static_cast<std::int32_t>(std::round(std::clamp(value, -kMost, kMost)));
}

/**
 * The height and baseline of every line, from the primary face alone. A set height is split above
 * and below the face's own, as paint's `text_origin` does; both are computed in font units, so they
 * are the same on every machine.
 */
LineMetrics metrics_of(const FaceChain& chain, std::int32_t size_units, float line_height_px) {
  const FT_FaceRec_& face = *nth(chain.faces, chain.primary)->face;
  // A font without outlines may say 0.
  const std::int64_t em = std::max<std::int64_t>(face.units_per_EM, 1) * kUnits;
  const std::int64_t ascent = std::int64_t{face.ascender} * size_units;
  const std::int64_t descent = -std::int64_t{face.descender} * size_units;

  if (line_height_px == 0) {
    return {
        .height = static_cast<double>(clamp_to_int32(round_ratio(ascent + descent, em))),
        .baseline = clamp_to_int32(round_ratio(ascent, em)),
    };
  }

  const double height = line_height_px;
  const auto face_shift = static_cast<double>(ascent - descent);

  return {
      .height = height,
      .baseline =
          rounded(((height * static_cast<double>(em)) + face_shift) / static_cast<double>(2 * em)),
  };
}

/** A line wider than the box keeps its start in it, whatever the alignment. */
std::int32_t aligned_x(const Line& line, std::int32_t box, Align align) {
  const std::int64_t free = std::int64_t{box} - line.width;
  const auto right = clamp_to_int32(free);

  if (free < 0) return line.rtl ? right : 0;

  switch (align) {
    case Align::kStart:
      return line.rtl ? right : 0;
    case Align::kEnd:
      return line.rtl ? 0 : right;
    case Align::kLeft:
      return 0;
    case Align::kRight:
      return right;
    case Align::kCenter:
      return right / 2;
  }

  return 0;
}

PixelRect united(const PixelRect& a, const PixelRect& b) {
  if (a.width == 0 || a.height == 0) return b;

  if (b.width == 0 || b.height == 0) return a;
  const std::int32_t left = std::min(a.x, b.x);
  const std::int32_t top = std::min(a.y, b.y);
  const std::int64_t right = std::max(std::int64_t{a.x} + a.width, std::int64_t{b.x} + b.width);
  const std::int64_t bottom = std::max(std::int64_t{a.y} + a.height, std::int64_t{b.y} + b.height);

  return {
      .x = left,
      .y = top,
      .width = clamp_to_int32(right - left),
      .height = clamp_to_int32(bottom - top),
  };
}

/** Step 8: aligns the lines in the box, and sets the layout's size and ink. */
void align_lines(LayoutEntry& entry, const std::vector<PixelRect>& ink, double line_height) {
  std::int32_t widest = 0;

  for (const Line& line : entry.lines) widest = std::max(widest, line.width);
  const std::int32_t box = entry.spec.width_px == kNoWidth ? widest : entry.spec.width_px;
  const auto count = entry.lines.size();
  LineOverhang& over = entry.overhang;

  for (std::size_t index = 0; index < count; ++index) {
    Line& line = nth(entry.lines, index);
    PixelRect reach = nth(ink, index);

    line.x = aligned_x(line, box, entry.spec.align);
    entry.has_rtl = entry.has_rtl || line.rtl;
    reach.x = clamp_to_int32(std::int64_t{reach.x} + line.x);
    reach.y = clamp_to_int32(std::int64_t{reach.y} + line.baseline);

    if (reach.width != 0) {
      const std::int64_t right = std::int64_t{reach.x} + reach.width;
      const std::int64_t bottom = std::int64_t{reach.y} + reach.height;

      over.left = std::max(over.left, clamp_to_int32(std::int64_t{line.x} - reach.x));
      over.right = std::max(over.right, clamp_to_int32(right - line.x - line.width));
      over.up = std::max(over.up, clamp_to_int32(std::int64_t{line.top} - reach.y));
      over.down =
          std::max(over.down, clamp_to_int32(bottom - line.top - std::int64_t{entry.line_height}));
    }

    entry.ink = united(entry.ink, reach);
  }

  entry.size = {
      .width = static_cast<std::uint32_t>(widest),
      .height = static_cast<std::uint32_t>(rounded(static_cast<double>(count) * line_height)),
  };
}

ParagraphSpec paragraph_spec(const LineSpec& spec, std::int32_t size_units,
                             std::size_t lines_before, bool text_follows) {
  const bool in_pixels = spec.break_size_units == 0;
  const std::int32_t given = in_pixels ? spec.width_px : spec.break_width_units;
  const std::int32_t break_size = spec.break_size_units == size_units ? 0 : spec.break_size_units;

  // Nothing of a clipped line that does not wrap depends on the width, so one entry serves all.
  const bool any_width =
      given == kNoWidth || (spec.wrap == Wrap::kNone && spec.overflow == Overflow::kClip);

  const std::int64_t width = std::int64_t{given} * (in_pixels ? kUnits : 1);

  const std::uint32_t lines_left =
      spec.max_lines == 0 ? 0 : spec.max_lines - static_cast<std::uint32_t>(lines_before);

  return {
      .width_units = any_width ? kNoLimit : width,
      .break_size_units = any_width ? 0 : break_size,
      .max_lines = lines_left,
      .wrap = spec.wrap,
      .overflow = spec.overflow,
      .text_follows = spec.max_lines != 0 && text_follows,
  };
}

/** Appends a paragraph's lines at its place in the text. */
void append_lines(LayoutEntry& entry, const ParagraphLines& from, const ParagraphSpan& span,
                  const LineMetrics& metrics) {
  const auto offset = static_cast<std::uint32_t>(span.start);
  const auto first_run = static_cast<std::uint32_t>(entry.runs.size());

  auto index = static_cast<std::int64_t>(entry.lines.size());
  const auto added = entry.lines.insert(entry.lines.end(), from.lines.begin(), from.lines.end());

  for (Line& line : std::ranges::subrange(added, entry.lines.end())) {
    const std::int32_t top = rounded(static_cast<double>(index) * metrics.height);

    line.start += offset;
    line.end += offset;
    line.top = top;
    line.baseline = clamp_to_int32(std::int64_t{top} + metrics.baseline);
    line.first_run += first_run;
    ++index;
  }

  const bool ellipsis = from.truncated && entry.spec.overflow == Overflow::kEllipsis;
  Line& last = entry.lines.back();

  // The hard break belongs to the line it ends. A cap or an ellipsis can end the lines before it.
  if (!ellipsis && last.end == span.end) last.end = static_cast<std::uint32_t>(span.next);
  entry.runs.insert(entry.runs.end(), from.runs.begin(), from.runs.end());
  entry.widest_units = std::max(entry.widest_units, from.widest_units);
  entry.truncated = entry.truncated || from.truncated;
}

TextStyle normalized(const TextStyle& style, const FaceChain& chain) {
  return {
      .size_units = std::clamp(style.size_units, 0, kMaxSizeUnits),
      .weight = static_cast<float>(nth(chain.faces, chain.primary)->weight),
      .direction = style.direction,
  };
}

LineSpec normalized(LineSpec spec) {
  spec.width_px = std::max(spec.width_px, 0);
  // The comparison is false for a NaN.
  spec.line_height_px = spec.line_height_px > 0 ? spec.line_height_px : 0.0F;
  spec.break_size_units = std::clamp(spec.break_size_units, 0, kMaxSizeUnits);
  spec.break_width_units = std::max(spec.break_width_units, 0);

  return spec;
}

Ellipsis ellipsis_in(const FaceChain& chain, std::int32_t size_units) {
  return ellipsis_of(font_at(*nth(chain.faces, chain.primary), size_units));
}

}  // namespace

PixelSize Layout::size() const { return entry_->size; }

std::int32_t Layout::widest_units() const { return entry_->widest_units; }

LineOverhang Layout::overhang() const { return entry_->overhang; }

bool Layout::has_rtl() const { return entry_->has_rtl; }

PixelRect Layout::ink_bounds() const { return entry_->ink; }

std::span<const Line> Layout::lines() const { return entry_->lines; }

std::span<const PlacedGlyph> Layout::glyphs(const Line& line) const {
  return entry_->owner->glyphs(*entry_, line);
}

std::span<const PlacedGlyph> Layout::ready_glyphs() const {
  return entry_->owner->ready_glyphs(*entry_);
}

bool Layout::truncated() const { return entry_->truncated; }

std::span<const CaretStop> Layout::stops(const Line& line) const {
  return entry_->owner->stops(*entry_, line);
}

Caret Layout::hit(std::int32_t x, std::int32_t y) const {
  return entry_->owner->hit(*entry_, x, y);
}

PixelRect Layout::caret_rect(Caret caret) const {
  return entry_->owner->caret_rect(*entry_, caret);
}

void Layout::selection_rects(std::uint32_t from, std::uint32_t to,
                             std::vector<PixelRect>& out) const {
  entry_->owner->selection_rects(*entry_, from, to, out);
}

std::uint32_t Layout::line_of(Caret caret) const { return caret_line(*entry_, caret); }

Ellipsis ellipsis_of(hb_font_t* font) {
  Ellipsis made;

  if (hb_font_get_nominal_glyph(font, U'\u2026', &made.glyph) == 0) {
    made.count = kMaxEllipsisGlyphs;
    hb_font_get_nominal_glyph(font, U'.', &made.glyph);
  }

  made.advance = hb_font_get_glyph_h_advance(font, made.glyph);
  made.ink = glyph_reach(font, {.id = made.glyph, .advance = made.advance});

  return made;
}

const Layout* Layouter::layout(std::string_view text, const TextStyle& style, const LineSpec& spec,
                               LayoutRef* ref) {
  const bool cut = text.size() > kMaxLayoutBytes;

  const StyledText key{
      .text = cut ? text.substr(0, code_point_start(text, kMaxLayoutBytes)) : text,
      .style = normalized(style, source_->chain_for(style.weight)),
      .fonts_epoch = source_->fonts_epoch(),
  };

  const LayoutEntry& entry = find_or_make(key, normalized(spec), cut, ref);

  if (ref != nullptr) *ref = {.id = entry.id, .hash = entry.hash};

  return &entry.view;
}

const Layout* Layouter::cached(const LayoutRef& ref, const TextStyle& style, const LineSpec& spec) {
  const LayoutEntry* found =
      cache_.find_named(ref, normalized(style, source_->chain_for(style.weight)),
                        source_->fonts_epoch(), normalized(spec));

  if (found == nullptr) return nullptr;
  ++hits_;

  return &found->view;
}

const Layout* Layouter::cached(const LayoutRef& ref) {
  const LayoutEntry* found = cache_.find_named(ref);

  if (found == nullptr) return nullptr;
  ++hits_;

  return &found->view;
}

const LayoutEntry& Layouter::find_or_make(const StyledText& key, const LineSpec& spec, bool cut,
                                          const LayoutRef* ref) {
  // To hash it, or to compare it with that of the layout the ref names.
  ++texts_read_;

  if (ref != nullptr) {
    if (const LayoutEntry* found = cache_.find_ref(*ref, key, spec, cut); found != nullptr) {
      ++hits_;

      return *found;
    }
  }

  const std::size_t hash = hash_of(key);

  if (const LayoutEntry* found = cache_.find_layout(key, spec, cut, hash); found != nullptr) {
    ++hits_;

    return *found;
  }

  return make(key, spec, cut, hash);
}

LayoutEntry& Layouter::make(const StyledText& key, const LineSpec& spec, bool cut,
                            std::size_t hash) {
  IdentityPtr known = cache_.find_identity(key, hash);
  LayoutEntry& entry = cache_.add_layout(spec, cut, hash);

  entry.owner = this;
  fill_lines(entry, key, hash, std::move(known));
  cache_.resize(entry);
  trim();

  return entry;
}

void Layouter::fill_lines(LayoutEntry& entry, const StyledText& key, std::size_t hash,
                          IdentityPtr known) {
  const bool cut = entry.cut;

  entry.truncated = cut;

  // What follows the cut is not looked at, so its last cluster may be half of one.
  const std::string_view text =
      cut ? key.text.substr(0, prev_grapheme(key.text, key.text.size())) : key.text;

  const ParagraphSpan first = paragraph_at(text, 0);

  // A text of one paragraph shares the key of its shape.
  const ShapeEntry* shape = !cut && !first.broken ? &shape_of(key, hash, known) : nullptr;

  if (shape != nullptr) {
    entry.identity = shape->identity;
  } else {
    entry.identity = known ? std::move(known) : cache_.make_identity(key, hash);
  }

  add_paragraphs(entry, text);
}

TextMeasure Layouter::measure_lines(std::string_view text, const TextStyle& style,
                                    const LineSpec& spec) {
  const bool cut = text.size() > kMaxLayoutBytes;

  const StyledText key{
      .text = cut ? text.substr(0, code_point_start(text, kMaxLayoutBytes)) : text,
      .style = normalized(style, source_->chain_for(style.weight)),
      .fonts_epoch = source_->fonts_epoch(),
  };

  LayoutEntry& entry = measured_scratch_;

  ++texts_read_;

  entry.lines.clear();
  entry.runs.clear();
  entry.widest_units = 0;
  entry.overhang = {};
  entry.has_rtl = false;
  entry.ink = {};
  entry.spec = normalized(spec);
  entry.cut = cut;
  fill_lines(entry, key, hash_of(key), nullptr);
  spare_shape(entry);

  // A key held here would keep a text alive that the cache drops.
  entry.parts.clear();
  entry.identity.reset();
  trim();

  return {
      .lines = static_cast<std::uint32_t>(entry.lines.size()),
      .widest_units = entry.widest_units,
      .overhang = entry.overhang,
      .has_rtl = entry.has_rtl,
  };
}

/** Paint asks for the shape of another size than measuring does, and keeps the quads it makes. So
 * neither shape of a label is of use again, unless it is broken to fit, which most never are. */
bool Layouter::spare_shape(const LayoutEntry& entry) {
  const bool any_width =
      entry.spec.width_px == kNoWidth && entry.spec.break_width_units == kNoWidth;

  if (paints_as_measured_ || !any_width || entry.lines.size() != 1) return false;
  cache_.spare_shape(*entry.identity);

  return true;
}

void Layouter::add_paragraphs(LayoutEntry& entry, std::string_view text) {
  const StyledText whole = entry.identity->key();
  const FaceChain chain = source_->chain_for(whole.style.weight);
  const LineMetrics metrics = metrics_of(chain, whole.style.size_units, entry.spec.line_height_px);

  entry.line_height = rounded(metrics.height);
  bool follows = true;

  ink_scratch_.clear();

  for (std::size_t start = 0; follows;) {
    const ParagraphSpan span = paragraph_at(text, start);
    StyledText key = whole;

    key.text = text.substr(span.start, span.end - span.start);

    LayoutPart part{
        .first_run = static_cast<std::uint32_t>(entry.runs.size()),
        .text_start = static_cast<std::uint32_t>(span.start),
    };

    const ParagraphSpec spec =
        paragraph_spec(entry.spec, whole.style.size_units, entry.lines.size(), span.broken);

    const bool alone = span.start == 0 && !span.broken;

    const ParagraphLines& lines =
        alone ? break_lines(key, spec, hash_of(key), part) : lines_of(key, spec, part);

    append_lines(entry, lines, span, metrics);
    ink_scratch_.insert(ink_scratch_.end(), lines.ink.begin(), lines.ink.end());

    if (!lines.runs.empty()) entry.parts.push_back(std::move(part));
    const bool capped = entry.spec.max_lines != 0 && entry.lines.size() >= entry.spec.max_lines;

    follows = span.broken && !capped;
    start = span.next;

    // Nothing of the paragraph is held here any more, so a text of many can give its parts back.
    if (!alone) trim();
  }

  align_lines(entry, ink_scratch_, metrics.height);
}

const ParagraphLines& Layouter::lines_of(const StyledText& key, const ParagraphSpec& spec,
                                         LayoutPart& part) {
  const std::size_t hash = hash_of(key);

  if (const LinesEntry* found = cache_.find_lines(key, spec, hash); found != nullptr) {
    part.paragraph = found->identity;

    return found->lines;
  }

  const ParagraphLines& broken = break_lines(key, spec, hash, part);
  LinesEntry& made = cache_.add_lines(spec, hash);

  made.identity = part.paragraph;
  made.lines = broken;
  cache_.resize(made);

  return made.lines;
}

const ParagraphLines& Layouter::break_lines(const StyledText& key, const ParagraphSpec& spec,
                                            std::size_t hash, LayoutPart& part) {
  ShapeEntry& shape = shape_of(key, hash, nullptr);
  note_room(shape, key.text, spec);
  const SizedParagraph painted = sized(shape, key.style, spec);
  SizedParagraph measured = painted;

  if (spec.break_size_units != 0) {
    StyledText other = key;

    other.style.size_units = spec.break_size_units;
    ShapeEntry& wrapped = shape_of(other, hash_of(other), nullptr);

    note_room(wrapped, key.text, spec);
    measured = sized(wrapped, other.style, spec);
  }

  break_paragraph(measured, painted, static_cast<std::uint32_t>(key.text.size()), spec,
                  direction_scratch_, lines_scratch_);
  part.paragraph = shape.identity;

  return lines_scratch_;
}

void Layouter::note_room(ShapeEntry& entry, std::string_view text, const ParagraphSpec& spec) {
  if (spec.width_units == kNoLimit) return;
  entry.has_room = true;

  if (spec.wrap == Wrap::kNone || entry.shape.has_line_breaks) return;
  find_line_breaks(text, shape_scratch_.breaks, entry.shape.flags);
  entry.shape.has_line_breaks = true;
}

SizedParagraph Layouter::sized(const ShapeEntry& shape, const TextStyle& style,
                               const ParagraphSpec& spec) const {
  SizedParagraph made{.shape = &shape.shape, .ellipsis = {}};

  if (spec.overflow == Overflow::kEllipsis) {
    made.ellipsis = ellipsis_in(source_->chain_for(style.weight), style.size_units);
  }

  return made;
}

ShapeEntry& Layouter::shape_of(const StyledText& key, std::size_t hash, IdentityPtr identity) {
  if (ShapeEntry* found = cache_.find_shape(key, hash); found != nullptr) return *found;
  ShapeEntry& made = cache_.add_shape(hash);

  made.identity = identity ? std::move(identity) : cache_.make_identity(key, hash);
  shape_paragraph(key.text, key.style, source_->chain_for(key.style.weight), shape_scratch_,
                  made.shape);
  cache_.resize(made);
  ++shaped_;

  return made;
}

PaintedLine& Layouter::painted_line(const LayoutEntry& entry, const Line& line) {
  PaintEntry* paint = cache_.find_paint(entry.id);

  if (paint == nullptr) paint = &cache_.add_paint(entry);

  // The last line that starts at the run or before it: an empty line starts where the next does.
  const auto after = std::ranges::upper_bound(entry.lines, line.first_run, {}, &Line::first_run);

  return nth(paint->lines, static_cast<std::size_t>(after - entry.lines.begin()) - 1);
}

bool Layouter::is_fresh(const PaintedLine& line) const {
  return line.epoch == source_->atlas_epoch() &&
         (line.incomplete_in == 0 || line.incomplete_in == cache_.frame());
}

std::span<const PlacedGlyph> Layouter::ready_glyphs(const LayoutEntry& entry) const {
  return is_fresh(entry.only) ? std::span<const PlacedGlyph>(entry.only.quads)
                              : std::span<const PlacedGlyph>();
}

std::span<const PlacedGlyph> Layouter::glyphs(LayoutEntry& entry, const Line& line) {
  if (line.run_count == 0) return {};
  const bool alone = entry.lines.size() == 1;
  PaintedLine& painted = alone ? entry.only : painted_line(entry, line);

  if (is_fresh(painted)) return painted.quads;
  const std::size_t before = painted.quads.capacity();
  bool complete = fill(entry, line, false, painted.quads);

  // The quads made before the atlas was emptied are gone with it, so the line starts again.
  if (!complete) {
    source_->make_room();
    complete = fill(entry, line, true, painted.quads);
  }

  painted.epoch = source_->atlas_epoch();
  painted.incomplete_in = complete ? 0 : cache_.frame();

  if (alone) {
    cache_.repaint(entry, painted, before);

    if (complete) leave_shape(entry, line);
  } else {
    cache_.repaint(*cache_.find_paint(entry.id), painted, before);
  }

  trim();

  return painted.quads;
}

void Layouter::leave_shape(const LayoutEntry& entry, const Line& line) {
  if (!spare_shape(entry)) cache_.leave_shape(*part_of(entry, line).paragraph);
}

const LayoutPart& Layouter::part_of(const LayoutEntry& entry, const Line& line) {
  return *std::prev(
      std::ranges::upper_bound(entry.parts, line.first_run, {}, &LayoutPart::first_run));
}

const ShapedParagraph& Layouter::shape_of(const LayoutPart& part) {
  return shape_of(part.paragraph->key(), part.paragraph->hash(), part.paragraph).shape;
}

bool Layouter::fill(const LayoutEntry& entry, const Line& line, bool leave_out,
                    std::vector<PlacedGlyph>& quads) {
  const LayoutPart& part = part_of(entry, line);
  const StyledText key = part.paragraph->key();
  const ShapedParagraph& shape = shape_of(part);
  const FaceChain chain = source_->chain_for(key.style.weight);
  bool complete = true;

  const auto runs = std::span(entry.runs).subspan(line.first_run, line.run_count);
  std::size_t count = 0;

  for (const VisualRun& run : runs) count += run.glyph_count;
  quads.clear();
  quads.reserve(count);

  for (const VisualRun& run : runs) {
    if (run.run == kEllipsisRun) {
      const Ellipsis mark = ellipsis_in(chain, key.style.size_units);
      std::array<ParagraphGlyph, kMaxEllipsisGlyphs> glyphs;

      glyphs.fill({.id = mark.glyph, .advance = mark.advance});
      complete &= place_run(std::span(glyphs).first(run.glyph_count), run, chain.primary,
                            key.style.size_units, leave_out, quads);
    } else {
      complete &= place_run(std::span(shape.glyphs).subspan(run.first_glyph, run.glyph_count), run,
                            nth(shape.runs, run.run).face, key.style.size_units, leave_out, quads);
    }

    if (!complete && !leave_out) return false;
  }

  return complete;
}

bool Layouter::place_run(std::span<const ParagraphGlyph> glyphs, const VisualRun& run,
                         std::uint32_t face, std::int32_t size_units, bool leave_out,
                         std::vector<PlacedGlyph>& quads) {
  const std::size_t count = glyphs.size();
  std::int64_t pen = run.pen;
  bool complete = true;

  for (std::size_t index = 0; index < count; ++index) {
    const ParagraphGlyph& glyph = nth(glyphs, run.reversed != 0 ? count - 1 - index : index);
    PlacedGlyph quad;
    const Placement placed = source_->place(face, glyph.id, size_units, quad);

    if (placed == Placement::kFull) {
      if (!leave_out) return false;
      complete = false;
    }

    if (placed == Placement::kPlaced) {
      // Whole-pixel pen positions: the atlas bitmaps are rendered with no sub-pixel offset.
      quad.x = clamp_to_int32(quad.x + round_pixels(pen + glyph.x_offset));
      quad.y = clamp_to_int32(quad.y - round_pixels(glyph.y_offset));
      quads.push_back(quad);
    }

    pen += glyph.advance;
  }

  return complete;
}

void Layouter::begin_frame() {
  // The clusters of a line of ordinary length. A line of a megabyte is not held for good. Assigning
  // {} would keep the memory: it is an assignment of an empty list.
  constexpr std::size_t kKeptCells = 4096;

  if (cell_scratch_.capacity() > kKeptCells) cell_scratch_ = std::vector<LineCell>();

  if (stop_scratch_.capacity() > kKeptCells) stop_scratch_ = std::vector<CaretStop>();
  cache_.begin_frame();
  trim();
}

void Layouter::clear() {
  cache_.clear();
  source_->layouts_take(cache_.bytes());
}

void Layouter::trim() {
  make_way();
  source_->layouts_take(cache_.bytes());
}

}  // namespace scx::text
