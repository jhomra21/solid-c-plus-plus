#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <vector>

#include "scx/edit/edit_state.h"

namespace scx::edit_cli {

/** How the made-up layout looks: a paragraph breaks after this many clusters, 0 for never. */
struct View {
  std::uint32_t columns = 0;
  bool rtl = false;
};

/**
 * A layout that needs no font: every cluster is one column wide. In a right-to-left view the next
 * cluster is on the left. With `wild` every answer is that caret, whatever was asked.
 */
class Columns final : public edit::Navigator {
 public:
  Columns(const edit::EditState& state, const View& view, std::optional<text::Caret> wild)
      : state_(&state), view_(view), wild_(wild) {}

  text::Caret visual(text::Caret from, int dx) const override;
  text::Caret vertical(text::Caret from, int dy, std::int32_t* goal_x) const override;
  text::Caret line_edge(text::Caret from, bool end) const override;
  bool is_rtl(text::Caret at) const override;

 private:
  /** The offsets where a caret can be in one line, and whether the paragraph goes on after it. */
  struct Line {
    std::vector<std::size_t> stops;
    bool wraps = false;
  };

  struct Place {
    std::size_t line = 0;
    std::size_t column = 0;
  };

  std::vector<Line> lines() const;
  static Place place_of(const std::vector<Line>& lines, text::Caret caret);
  static text::Caret caret_in(const Line& line, std::size_t column);

  const edit::EditState* state_;
  View view_;
  std::optional<text::Caret> wild_;
};

}  // namespace scx::edit_cli
