#include "columns.h"

#include <algorithm>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/text/segment.h"

namespace scx::edit_cli {

using text::Affinity;
using text::Caret;

std::vector<Columns::Line> Columns::lines() const {
  const std::string_view text = state_->text();
  std::vector<Line> lines{Line{.stops = {0}}};

  for (std::size_t at = 0; at < text.size();) {
    const std::size_t next = text::next_grapheme(text, at);

    if (nth(text, at) == '\n') {
      lines.push_back({.stops = {next}});
    } else {
      if (view_.columns != 0 && lines.back().stops.size() > view_.columns) {
        lines.back().wraps = true;
        lines.push_back({.stops = {at}});
      }

      lines.back().stops.push_back(next);
    }

    at = next;
  }

  return lines;
}

Columns::Place Columns::place_of(const std::vector<Line>& lines, Caret caret) {
  Place found;

  for (std::size_t index = 0; index < lines.size(); ++index) {
    const Line& line = nth(lines, index);
    const auto stop = std::ranges::find(line.stops, caret.offset);

    if (stop == line.stops.end()) continue;
    found = {.line = index, .column = static_cast<std::size_t>(stop - line.stops.begin())};

    // The end of a line that wraps is also the start of the next one.
    if (caret.affinity == Affinity::kUpstream) break;
  }

  return found;
}

Caret Columns::caret_in(const Line& line, std::size_t column) {
  const std::size_t last = line.stops.size() - 1;
  const std::size_t at = std::min(column, last);

  return {
      .offset = static_cast<std::uint32_t>(nth(line.stops, at)),
      .affinity = line.wraps && at == last ? Affinity::kUpstream : Affinity::kDownstream,
  };
}

Caret Columns::visual(Caret from, int dx) const {
  if (wild_) return *wild_;
  const std::string_view text = state_->text();
  const bool forward = (dx > 0) != view_.rtl;

  return {
      .offset = static_cast<std::uint32_t>(forward ? text::next_grapheme(text, from.offset)
                                                   : text::prev_grapheme(text, from.offset)),
  };
}

Caret Columns::vertical(Caret from, int dy, std::int32_t* goal_x) const {
  if (wild_) return *wild_;
  const std::vector<Line> all = lines();
  const Place place = place_of(all, from);

  if (*goal_x == edit::kNoGoal) *goal_x = static_cast<std::int32_t>(place.column);

  if (dy < 0 ? place.line == 0 : place.line + 1 == all.size()) return from;

  return caret_in(nth(all, dy < 0 ? place.line - 1 : place.line + 1),
                  static_cast<std::size_t>(*goal_x));
}

Caret Columns::line_edge(Caret from, bool end) const {
  if (wild_) return *wild_;
  const std::vector<Line> all = lines();
  const Line& line = nth(all, place_of(all, from).line);

  return caret_in(line, end ? line.stops.size() : 0);
}

bool Columns::is_rtl(Caret /*at*/) const { return view_.rtl; }

}  // namespace scx::edit_cli
