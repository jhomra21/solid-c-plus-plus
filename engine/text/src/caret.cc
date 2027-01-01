#include "caret.h"

#include <algorithm>
#include <utility>

#include "layouter.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "unicode.h"

namespace scx::text {

namespace {

/** The glyphs of one shaping cluster, with their place from the start of the line in 26.6 units. */
struct GlyphGroup {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  std::int64_t left = 0;
  std::int64_t right = 0;
};

/** Collects the cells of a line, run by run. */
class CellWalk {
 public:
  CellWalk(const ShapedParagraph& shaped, std::int32_t line_x, std::uint32_t text_start,
           std::vector<LineCell>& out)
      : shaped_(&shaped), line_x_(line_x), text_start_(text_start), out_(&out) {}

  void add(const VisualRun& visual) {
    const ShapedRun& run = nth(shaped_->runs, visual.run);
    const auto glyphs = std::span(shaped_->glyphs).subspan(run.first_glyph, run.glyph_count);
    const std::uint32_t first = visual.first_glyph - run.first_glyph;
    const std::uint32_t last = first + visual.glyph_count;
    std::int64_t pen = visual.pen;

    rtl_ = run.rtl != (visual.reversed != 0);

    for (std::uint32_t taken = 0; taken < visual.glyph_count;) {
      const std::uint32_t at = visual.reversed != 0 ? last - 1 - taken : first + taken;
      const GlyphGroup group = group_at(glyphs, run, at, pen, taken);

      add_group(group);
      pen = group.right;
    }
  }

 private:
  /** The group that the glyph `at` is in, whole. Adds its glyphs to `taken`. */
  static GlyphGroup group_at(std::span<const ParagraphGlyph> glyphs, const ShapedRun& run,
                             std::uint32_t at, std::int64_t pen, std::uint32_t& taken) {
    const std::uint32_t cluster = nth(glyphs, at).cluster;
    std::uint32_t low = at;
    std::uint32_t high = at + 1;

    while (low > 0 && nth(glyphs, low - 1).cluster == cluster) --low;

    while (high < glyphs.size() && nth(glyphs, high).cluster == cluster) ++high;
    GlyphGroup made{.start = cluster, .end = run.end, .left = pen, .right = pen};

    for (const ParagraphGlyph& glyph : glyphs.subspan(low, high - low)) made.right += glyph.advance;

    // The next cluster of the text is on the right in one direction and on the left in the other.
    if (run.rtl && low > 0) made.end = nth(glyphs, low - 1).cluster;

    if (!run.rtl && high < glyphs.size()) made.end = nth(glyphs, high).cluster;
    taken += high - low;

    return made;
  }

  /** Whether a caret may be at an offset of the paragraph. */
  bool is_edge(std::uint32_t at) const {
    return at >= shaped_->flags.size() || (nth(shaped_->flags, at) & kClusterStart) != 0 ||
           planted::active(planted::kCaretMidCluster);
  }

  std::uint32_t next_edge(std::uint32_t at, std::uint32_t end) const {
    ++at;

    while (at < end && !is_edge(at)) ++at;

    return at;
  }

  void add_group(const GlyphGroup& group) {
    std::uint32_t count = 0;

    for (std::uint32_t at = group.start; at < group.end; at = next_edge(at, group.end)) ++count;
    const std::size_t from = out_->size();
    std::uint32_t at = group.start;

    for (std::uint32_t index = 0; index < count; ++index) {
      const std::uint32_t next = next_edge(at, group.end);

      push(group, {.start = at, .end = next}, index, count);
      at = next;
    }

    // They were found in the order of the text.
    if (rtl_) std::reverse(out_->begin() + static_cast<std::ptrdiff_t>(from), out_->end());
    join(from);
  }

  struct Range {
    std::uint32_t start = 0;
    std::uint32_t end = 0;
  };

  void push(const GlyphGroup& group, const Range& range, std::uint32_t index, std::uint32_t count) {
    const std::int64_t width = group.right - group.left;
    const std::int64_t near = width * index / count;
    const std::int64_t far = width * (index + 1) / count;

    out_->push_back({
        .start = text_start_ + range.start,
        .end = text_start_ + range.end,
        .left = pixel(rtl_ ? group.right - far : group.left + near),
        .right = pixel(rtl_ ? group.right - near : group.left + far),
        .rtl = rtl_,
    });
  }

  /** Joins a cell to the one on its left when no caret may be between them. */
  void join(std::size_t at) {
    if (at == 0 || at >= out_->size()) return;
    const LineCell& cell = nth(*out_, at);
    LineCell& before = nth(*out_, at - 1);
    const std::uint32_t between = rtl_ ? cell.end : cell.start;

    if (between != (rtl_ ? before.start : before.end) || is_edge(between - text_start_)) return;
    before.start = std::min(before.start, cell.start);
    before.end = std::max(before.end, cell.end);
    before.right = cell.right;
    out_->erase(out_->begin() + static_cast<std::ptrdiff_t>(at));
  }

  std::int32_t pixel(std::int64_t units) const {
    return clamp_to_int32(line_x_ + round_pixels(units));
  }

  const ShapedParagraph* shaped_;
  std::int64_t line_x_;
  std::uint32_t text_start_;
  std::vector<LineCell>* out_;
  bool rtl_ = false;
};

/** Adds a stop, in one with the stop before it when both are the same place in the text. */
void add_stop(CaretStop stop, std::vector<CaretStop>& out) {
  // A font may have a cluster with a negative advance. The list is in order all the same.
  if (!out.empty()) stop.x = std::max(stop.x, out.back().x);

  if (!out.empty() && out.back().offset == stop.offset && out.back().x == stop.x) {
    out.back().affinity = Affinity::kDownstream;
  } else {
    out.push_back(stop);
  }
}

}  // namespace

void find_cells(const ShapedParagraph& shaped, std::span<const VisualRun> runs, const Line& line,
                std::uint32_t text_start, std::vector<LineCell>& out) {
  CellWalk walk(shaped, line.x, text_start, out);

  out.clear();

  for (const VisualRun& run : runs) {
    if (run.run != kEllipsisRun) walk.add(run);
  }
}

void find_stops(std::span<const LineCell> cells, const Line& line, std::uint32_t end,
                std::vector<CaretStop>& out) {
  out.clear();

  for (const LineCell& cell : cells) {
    const CaretStop first{.offset = cell.start, .affinity = Affinity::kDownstream};
    const CaretStop last{.offset = cell.end, .affinity = Affinity::kUpstream};
    CaretStop left = cell.rtl ? last : first;
    CaretStop right = cell.rtl ? first : last;

    left.x = cell.left;
    right.x = cell.right;
    add_stop(left, out);
    add_stop(right, out);
  }

  // An empty line, text without a glyph, or nothing but an ellipsis is one place: where the text
  // would start.
  if (out.empty()) {
    const std::int32_t x = line.rtl ? clamp_to_int32(std::int64_t{line.x} + line.width) : line.x;

    out.push_back({.offset = line.start, .affinity = Affinity::kDownstream, .x = x});

    if (end > line.start) {
      out.push_back({.offset = end, .affinity = Affinity::kUpstream, .x = x});
    }
  }
}

const CaretStop& stop_of(std::span<const CaretStop> stops, const Caret& caret) {
  const CaretStop* best = &stops.front();

  // The nearest offset first, and then the affinity. A caret that was inside a cluster goes to the
  // start of it.
  const auto rank = [&](const CaretStop& stop) {
    const auto wanted = stop.offset == caret.offset ? caret.affinity : Affinity::kDownstream;
    const std::int64_t past = stop.offset > caret.offset ? -1 : std::int64_t{stop.offset};

    return (past * 2) + (stop.affinity == wanted ? 1 : 0);
  };

  for (const CaretStop& stop : stops) {
    if (rank(stop) > rank(*best)) best = &stop;
  }

  return *best;
}

const CaretStop& nearest_stop(std::span<const CaretStop> stops, std::int32_t x) {
  const auto after = std::ranges::upper_bound(stops, x, {}, &CaretStop::x);

  if (after == stops.begin()) return stops.front();
  const CaretStop& left = *std::prev(after);

  if (after == stops.end()) return left;
  const CaretStop& right = *after;

  return std::int64_t{x} - left.x < std::int64_t{right.x} - x ? left : right;
}

void add_selection(std::span<const LineCell> cells, std::uint32_t from, std::uint32_t to,
                   std::int32_t top, std::int32_t height, std::vector<PixelRect>& out) {
  const std::size_t first = out.size();

  for (const LineCell& cell : cells) {
    // As for a caret, an end inside a cluster is at the start of it.
    if (cell.end <= from || cell.end > to || cell.left >= cell.right) continue;

    if (out.size() > first && std::int64_t{out.back().x} + out.back().width >= cell.left) {
      out.back().width = clamp_to_int32(std::int64_t{cell.right} - out.back().x);
    } else {
      out.push_back({
          .x = cell.left,
          .y = top,
          .width = clamp_to_int32(std::int64_t{cell.right} - cell.left),
          .height = height,
      });
    }
  }
}

std::uint32_t caret_line(const LayoutEntry& entry, const Caret& caret) {
  const auto after = std::ranges::upper_bound(entry.lines, caret.offset, {}, &Line::start);
  const auto index = static_cast<std::uint32_t>(after - entry.lines.begin()) - 1;

  // The end of a line that wraps is the start of the next one, and the affinity says which is
  // meant.
  const bool at_wrap = index > 0 && nth(entry.lines, index).start == caret.offset &&
                       hard_break_before(entry.identity->key().text, caret.offset) == 0;

  return at_wrap && caret.affinity == Affinity::kUpstream ? index - 1 : index;
}

std::span<const LineCell> Layouter::cells(const LayoutEntry& entry, const Line& line) {
  cell_scratch_.clear();

  if (line.run_count == 0) return {};
  const LayoutPart& part = part_of(entry, line);

  find_cells(shape_of(part), std::span(entry.runs).subspan(line.first_run, line.run_count), line,
             part.text_start, cell_scratch_);
  trim();

  return cell_scratch_;
}

std::span<const CaretStop> Layouter::stops(const LayoutEntry& entry, const Line& line) {
  const std::size_t broken =
      line.end > line.start ? hard_break_before(entry.identity->key().text, line.end) : 0;

  find_stops(cells(entry, line), line, line.end - static_cast<std::uint32_t>(broken),
             stop_scratch_);

  return stop_scratch_;
}

Caret Layouter::hit(const LayoutEntry& entry, std::int32_t x, std::int32_t y) {
  const auto after = std::ranges::upper_bound(entry.lines, y, {}, &Line::top);
  const Line& line = after == entry.lines.begin() ? entry.lines.front() : *std::prev(after);
  const CaretStop& stop = nearest_stop(stops(entry, line), x);

  return {.offset = stop.offset, .affinity = stop.affinity};
}

PixelRect Layouter::caret_rect(const LayoutEntry& entry, const Caret& caret) {
  const Line& line = nth(entry.lines, caret_line(entry, caret));

  return {
      .x = stop_of(stops(entry, line), caret).x,
      .y = line.top,
      .width = 1,
      .height = entry.line_height,
  };
}

void Layouter::selection_rects(const LayoutEntry& entry, std::uint32_t from, std::uint32_t to,
                               std::vector<PixelRect>& out) {
  if (from > to) std::swap(from, to);

  const auto last = std::ranges::lower_bound(entry.lines, to, {}, &Line::start);
  const auto first = std::ranges::upper_bound(entry.lines.begin(), last, from, {}, &Line::end);

  for (const Line& line : std::ranges::subrange(first, last)) {
    add_selection(cells(entry, line), from, to, line.top, entry.line_height, out);
  }
}

}  // namespace scx::text
