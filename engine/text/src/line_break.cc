#include "line_break.h"

#include <algorithm>
#include <limits>
#include <span>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/text/limits.h"
#include "unicode.h"

namespace scx::text {

namespace {

constexpr std::int64_t kUnits = 64;

static_assert(std::numeric_limits<std::int32_t>::max() / kUnits == kMaxPenPixels);

/** The whole pixel at or below a place in 26.6 units. */
std::int64_t floor_pixels(std::int64_t units) {
  return units >= 0 ? units / kUnits : -((kUnits - 1 - units) / kUnits);
}

/** The glyphs of one shaping cluster, which no line can split. */
struct GlyphCluster {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  std::int64_t advance = 0;
  std::uint8_t flags = 0;
};

/** Walks a paragraph's shaping clusters in the order of the text, whatever their direction. */
class ClusterWalk {
 public:
  ClusterWalk(const ShapedParagraph& shaped, std::uint32_t size) : shaped_(&shaped), size_(size) {}

  bool done() const { return run_ >= shaped_->runs.size(); }

  GlyphCluster next() {
    const ShapedRun& run = nth(shaped_->runs, run_);
    GlyphCluster made{.start = cluster_of(run, taken_)};

    while (taken_ < run.glyph_count && cluster_of(run, taken_) == made.start) {
      made.advance += glyph(run, taken_).advance;
      ++taken_;
    }

    made.end = taken_ < run.glyph_count ? cluster_of(run, taken_) : run.end;
    made.flags = made.start < size_ ? nth(shaped_->flags, made.start) : std::uint8_t{0};

    if (taken_ >= run.glyph_count) {
      ++run_;
      taken_ = 0;
    }

    return made;
  }

 private:
  /** Right-to-left glyphs are stored left to right, so the text's order is the other way. */
  const ParagraphGlyph& glyph(const ShapedRun& run, std::uint32_t logical) const {
    const std::uint32_t index = run.rtl ? run.glyph_count - 1 - logical : logical;

    return nth(shaped_->glyphs, std::size_t{run.first_glyph} + index);
  }

  std::uint32_t cluster_of(const ShapedRun& run, std::uint32_t logical) const {
    return run.glyph_count == 0 ? run.start : glyph(run, logical).cluster;
  }

  const ShapedParagraph* shaped_;
  std::uint32_t size_;
  std::size_t run_ = 0;
  std::uint32_t taken_ = 0;
};

/** A place in the text a line can end, and the line up to it. */
struct Stop {
  ClusterWalk walk;
  std::uint32_t at = 0;
  /** After the last cluster that is not a hanging space. */
  std::uint32_t content_end = 0;
  std::int64_t content = 0;
  std::int64_t total = 0;
};

Stop taken(const Stop& before, const ClusterWalk& after, const GlyphCluster& cluster) {
  Stop stop = before;

  stop.walk = after;
  stop.at = cluster.end;
  stop.total += cluster.advance;

  if ((cluster.flags & kHangs) == 0) {
    stop.content = stop.total;
    stop.content_end = cluster.end;
  }

  return stop;
}

/** The last places a line can end, as it is filled. */
struct Chances {
  Stop opportunity;
  Stop inside_word;

  void see(const Stop& now, std::uint8_t flags) {
    if ((flags & kBreakBefore) != 0) opportunity = now;

    if ((flags & kClusterStart) != 0) inside_word = now;
  }

  const Stop& best(std::uint32_t line_start) const {
    return opportunity.at > line_start ? opportunity : inside_word;
  }
};

/**
 * Greedy first fit: the line that starts at `from`, ended at the last break opportunity that fits,
 * or inside a word at the last cluster that fits. It has at least one cluster. Each line looks at
 * most one line's worth past its end, so a paragraph takes time in proportion to its length.
 */
Stop fill_line(const Stop& from, std::int64_t limit) {
  Stop now = from;
  Chances chances{.opportunity = from, .inside_word = from};
  const bool late = planted::active(planted::kWrapOffByOneCluster);

  while (!now.walk.done()) {
    ClusterWalk after = now.walk;
    const GlyphCluster cluster = after.next();

    if (now.at > from.at) chances.see(now, cluster.flags);
    const std::int64_t added = late ? 0 : cluster.advance;
    const bool fits = (cluster.flags & kHangs) != 0 || now.total + added <= limit;

    if (!fits && chances.best(from.at).at > from.at) return chances.best(from.at);
    now = taken(now, after, cluster);
  }

  return now;
}

/** The longest part of a line, up to `end`, whose clusters take at most `room`. It may be empty. */
Stop cut_line(const Stop& from, std::uint32_t end, std::int64_t room) {
  Stop now = from;
  Stop best = from;

  while (!now.walk.done() && now.at < end && now.content <= room) {
    ClusterWalk after = now.walk;
    const GlyphCluster cluster = after.next();

    now = taken(now, after, cluster);
    const bool whole = after.done() || (after.next().flags & kClusterStart) != 0;

    if (whole && now.content <= room) best = now;
  }

  return best;
}

/** The line from `from` to a place found in the same paragraph at another size. */
Stop advanced(const Stop& from, std::uint32_t to) {
  Stop now = from;

  while (!now.walk.done() && now.at < to) {
    ClusterWalk after = now.walk;
    const GlyphCluster cluster = after.next();

    now = taken(now, after, cluster);
  }

  return now;
}

/** Collects the visual runs of one line, and its ink. */
class LineRuns {
 public:
  LineRuns(const ShapedParagraph& shaped, std::int64_t pen, std::vector<VisualRun>& out)
      : shaped_(&shaped), out_(&out), pen_(pen) {}

  /** The glyphs of a part of the line with one direction, left to right. */
  void add(const DirectionRun& part) {
    const auto& runs = shaped_->runs;
    const auto first = std::ranges::upper_bound(runs, part.start, {}, &ShapedRun::end);
    const auto last = std::ranges::lower_bound(runs, part.end, {}, &ShapedRun::start);

    if (first >= last) return;
    const std::span<const ShapedRun> inside(first, last);
    const std::size_t count = inside.size();

    for (std::size_t index = 0; index < count; ++index) {
      add_run(part, nth(inside, part.rtl ? count - 1 - index : index));
    }
  }

  void add_ellipsis(const Ellipsis& ellipsis) {
    push({.run = kEllipsisRun, .glyph_count = ellipsis.count}, ellipsis.width(), ellipsis.ink);
  }

  /** One pixel wider on every side than the runs, for the rounding of the pen and the outline. */
  PixelRect ink() const {
    if (!any_) return {};
    const std::int64_t left = floor_pixels(left_) - 1;
    const std::int64_t top = floor_pixels(-up_) - 1;

    return {
        .x = clamp_to_int32(left),
        .y = clamp_to_int32(top),
        .width = clamp_to_int32(ceil_pixels(right_) + 1 - left),
        .height = clamp_to_int32(ceil_pixels(down_) + 1 - top),
    };
  }

 private:
  void add_run(const DirectionRun& part, const ShapedRun& run) {
    const auto glyphs = std::span(shaped_->glyphs).subspan(run.first_glyph, run.glyph_count);

    // Clusters rise from left to right in one direction and fall in the other.
    const auto from = std::ranges::partition_point(glyphs, [&](const ParagraphGlyph& glyph) {
      return run.rtl ? glyph.cluster >= part.end : glyph.cluster < part.start;
    });

    const auto to = std::ranges::partition_point(glyphs, [&](const ParagraphGlyph& glyph) {
      return run.rtl ? glyph.cluster >= part.start : glyph.cluster < part.end;
    });

    if (from >= to) return;
    std::int64_t advance = 0;

    for (const ParagraphGlyph& glyph : std::span(from, to)) advance += glyph.advance;

    push(
        {
            .run = static_cast<std::uint32_t>(&run - shaped_->runs.data()),
            .first_glyph = run.first_glyph + static_cast<std::uint32_t>(from - glyphs.begin()),
            .glyph_count = static_cast<std::uint32_t>(to - from),
            .reversed = part.rtl != run.rtl ? 1U : 0U,
        },
        advance, run.ink);
  }

  void push(VisualRun run, std::int64_t advance, const InkReach& reach) {
    const std::int64_t left = pen_ - reach.left;
    const std::int64_t right = pen_ + advance + reach.right;

    run.pen = clamp_to_int32(pen_);
    out_->push_back(run);
    left_ = any_ ? std::min(left_, left) : left;
    right_ = any_ ? std::max(right_, right) : right;
    up_ = std::max(up_, std::int64_t{reach.up});
    down_ = std::max(down_, std::int64_t{reach.down});
    any_ = true;
    pen_ += advance;
  }

  const ShapedParagraph* shaped_;
  std::vector<VisualRun>* out_;
  std::int64_t pen_;
  std::int64_t left_ = 0;
  std::int64_t right_ = 0;
  std::int64_t up_ = 0;
  std::int64_t down_ = 0;
  bool any_ = false;
};

/** Where the last cluster of a line starts. */
std::uint32_t last_cluster(const Stop& from, std::uint32_t end) {
  ClusterWalk walk = from.walk;
  std::uint32_t start = from.at;

  for (std::uint32_t at = from.at; at < end && !walk.done();) {
    start = at;
    at = walk.next().end;
  }

  return start;
}

/** Breaks one paragraph, line by line, until its end or the cap. */
class Breaker {
 public:
  Breaker(const SizedParagraph& measured, const SizedParagraph& painted, std::uint32_t size,
          const ParagraphSpec& spec, std::vector<DirectionRun>& directions, ParagraphLines& out)
      : measured_(&measured),
        painted_(&painted),
        shaped_(painted.shape),
        size_(size),
        spec_(spec),
        directions_(&directions),
        out_(&out) {}

  void run() {
    const std::int64_t wrap_at = spec_.wrap == Wrap::kWrap ? spec_.width_units : kNoLimit;
    Stop start{.walk = ClusterWalk(*measured_->shape, size_)};
    Stop painted_start{.walk = ClusterWalk(*shaped_, size_)};

    while (true) {
      const Stop end = fill_line(start, wrap_at);
      const Stop painted_end = painted_at(painted_start, end);
      const bool capped = spec_.max_lines != 0 && out_->lines.size() + 1 >= spec_.max_lines;
      const bool last = end.at >= size_;
      const bool leaves_out = capped && (!last || spec_.text_follows);

      if (ends_in_ellipsis(end, leaves_out)) {
        const Stop cut = cut_line(start, end.at, ellipsis_room());

        finish_with_ellipsis(painted_start, painted_at(painted_start, cut));
      } else {
        finish_plain(painted_start, painted_end, leaves_out);
      }

      if (last || capped) return;
      start = next_line(end);
      painted_start = next_line(painted_end);
    }
  }

 private:
  static Stop next_line(const Stop& end) {
    return {.walk = end.walk, .at = end.at, .content_end = end.at};
  }

  /** A place in the measured paragraph, in the painted one. */
  Stop painted_at(const Stop& painted_from, const Stop& found) const {
    return measured_->shape == shaped_ ? found : advanced(painted_from, found.at);
  }

  bool ends_in_ellipsis(const Stop& end, bool leaves_out) const {
    const bool overflows = spec_.wrap == Wrap::kNone && end.content > spec_.width_units;

    return spec_.overflow == Overflow::kEllipsis && (leaves_out || overflows);
  }

  std::int64_t ellipsis_room() const {
    return spec_.width_units == kNoLimit ? kNoLimit
                                         : spec_.width_units - measured_->ellipsis.width();
  }

  void finish_plain(const Stop& from, const Stop& end, bool leaves_out) {
    const bool rtl = shaped_->bidi.rtl();
    // White space at the end of a line that does not wrap is part of it, as in shape().
    const std::int64_t width = spec_.wrap == Wrap::kWrap ? end.content : end.total;
    LineRuns runs = begin(rtl ? width - end.total : 0);

    const bool drops = planted::active(planted::kLineDropsTrailingCluster) && end.at < size_;

    add_text(runs, from.at, drops ? last_cluster(from, end.at) : end.at);
    push_line({.start = from.at, .end = end.at, .width = ceil_pixels(width), .rtl = rtl}, runs,
              width, leaves_out);
  }

  void finish_with_ellipsis(const Stop& from, const Stop& cut) {
    const bool rtl = shaped_->bidi.rtl();
    const Ellipsis& ellipsis = painted_->ellipsis;
    const std::int64_t width = cut.content + ellipsis.width();
    LineRuns runs = begin(0);

    // The ellipsis is at the end of the text, so at the left of a right-to-left line.
    if (rtl) runs.add_ellipsis(ellipsis);
    add_text(runs, from.at, cut.content_end);

    if (!rtl) runs.add_ellipsis(ellipsis);

    push_line(
        {
            .start = from.at,
            .end = cut.content_end,
            .width = ceil_pixels(width),
            .rtl = rtl,
        },
        runs, width, true);
  }

  LineRuns begin(std::int64_t pen) {
    first_run_ = static_cast<std::uint32_t>(out_->runs.size());

    return {*shaped_, pen, out_->runs};
  }

  void add_text(LineRuns& runs, std::uint32_t start, std::uint32_t end) {
    directions_->clear();
    shaped_->bidi.visual_runs(start, end, *directions_);

    for (const DirectionRun& part : *directions_) runs.add(part);
  }

  void push_line(Line line, const LineRuns& runs, std::int64_t width, bool truncated) {
    out_->widest_units = std::max(out_->widest_units, clamp_to_int32(width));
    line.first_run = first_run_;
    line.run_count = static_cast<std::uint32_t>(out_->runs.size()) - first_run_;
    line.truncated = truncated;
    out_->truncated = out_->truncated || truncated;
    out_->lines.push_back(line);
    out_->ink.push_back(runs.ink());
  }

  const SizedParagraph* measured_;
  const SizedParagraph* painted_;
  const ShapedParagraph* shaped_;
  std::uint32_t size_;
  ParagraphSpec spec_;
  std::vector<DirectionRun>* directions_;
  ParagraphLines* out_;
  std::uint32_t first_run_ = 0;
};

}  // namespace

std::int32_t clamp_to_int32(std::int64_t value) {
  return static_cast<std::int32_t>(std::clamp<std::int64_t>(
      value, std::numeric_limits<std::int32_t>::min(), std::numeric_limits<std::int32_t>::max()));
}

std::int32_t ceil_pixels(std::int64_t units) {
  return clamp_to_int32(floor_pixels(units + kUnits - 1));
}

std::int64_t round_pixels(std::int64_t units) {
  constexpr std::int64_t kHalf = kUnits / 2;

  return units >= 0 ? (units + kHalf) / kUnits : -((kHalf - units) / kUnits);
}

std::size_t ParagraphLines::bytes() const {
  return (lines.capacity() * sizeof(Line)) + (ink.capacity() * sizeof(PixelRect)) +
         (runs.capacity() * sizeof(VisualRun));
}

void ParagraphLines::clear() {
  lines.clear();
  ink.clear();
  runs.clear();
  widest_units = 0;
  truncated = false;
}

void break_paragraph(const SizedParagraph& measured, const SizedParagraph& painted,
                     std::uint32_t size, const ParagraphSpec& spec,
                     std::vector<DirectionRun>& direction_scratch, ParagraphLines& out) {
  out.clear();
  Breaker(measured, painted, size, spec, direction_scratch, out).run();
}

}  // namespace scx::text
