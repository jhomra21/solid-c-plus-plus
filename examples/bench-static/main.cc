#include <cstdint>
#include <cstdio>
#include <exception>
#include <format>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * A static scene of 5,081 nodes for the frame-time criterion of D-57 (P2): a grid of 40 rows of
 * 42 cells, each cell a bordered box with a number and a dot, with a few gradients, shadows,
 * clips and transforms among them. Nothing in it changes, so a window shows it once; `--bench`
 * forces a redraw of every frame and tools/e2e/bench-static.test.ts checks that the `work` stage
 * stays under 2 ms at the 95th percentile. Everything is inside the window, so culling skips none.
 */
constexpr scx::Color kPage = scx::unpack_rgba8(0x14161aff);
constexpr scx::Color kCell = scx::unpack_rgba8(0x23262eff);
constexpr scx::Color kCellAlt = scx::unpack_rgba8(0x2c3039ff);
constexpr scx::Color kEdge = scx::unpack_rgba8(0x3d4350ff);
constexpr scx::Color kText = scx::unpack_rgba8(0xe6e8ecff);
constexpr scx::Color kDot = scx::unpack_rgba8(0x3b82f6ff);
constexpr scx::Color kDotTo = scx::unpack_rgba8(0x22c55eff);
constexpr scx::Color kShadow = scx::unpack_rgba8(0x000000b3);

constexpr int kRows = 40;
constexpr int kColumns = 42;
constexpr float kCellWidth = 38;
constexpr float kRowHeight = 24;
constexpr float kWidth = kCellWidth * kColumns;
constexpr float kHeight = kRowHeight * kRows;
constexpr float kBoxWidth = 36;
constexpr float kBoxHeight = 22;
constexpr float kLabelSize = 10;
constexpr float kDotSize = 6;
constexpr std::uint32_t kFontWeight = 600;

struct State {};

/** The grid position decides everything, so the scene is the same on every run. */
scx::tree::Element cell(int row, int column) {
  const int index = (row * kColumns) + column;
  const bool alt = (row + column) % 2 == 1;

  auto label = scx::tree::text(std::format("{}", index % 1000))
                   .font_size(kLabelSize)
                   .font_weight(kFontWeight)
                   .line_height(12)
                   .color(kText);

  auto dot = scx::tree::el().size(kDotSize, kDotSize).radius(kDotSize / 2).absolute(28, 3);

  dot = index % 5 == 0 ? std::move(dot).gradient(kDotTo, 90).fill(kDot) : std::move(dot).fill(kDot);

  auto box = scx::tree::el()
                 .size(kBoxWidth, kBoxHeight)
                 .padding(3)
                 .radius(4)
                 .fill(alt ? kCellAlt : kCell)
                 .border(1, kEdge)
                 .child(std::move(label))
                 .child(std::move(dot));

  if (index % 97 == 0) box = std::move(box).shadow(0, 2, 6, 0, kShadow);

  if (index % 211 == 0) box = std::move(box).scale(0.9F);

  if (index % 173 == 0) box = std::move(box).translate(1, 1);

  return box;
}

scx::tree::Element grid_row(int row) {
  auto line = scx::tree::row().size(kWidth, kRowHeight);

  for (int column = 0; column < kColumns; ++column) line = std::move(line).child(cell(row, column));

  // Three rows clip what their cells draw past the row, as a scrolling list does.
  if (row % 13 == 6) line = std::move(line).clip();

  return line;
}

scx::tree::Element view(const State& /*state*/, const scx::Cx<State>& /*cx*/) {
  auto page = scx::tree::col().key("page").size(kWidth, kHeight).fill(kPage);

  for (int row = 0; row < kRows; ++row) page = std::move(page).child(grid_row(row));

  return page;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return scx::run(scx::AppSpec<State>("scx-bench-static")
                        .title("scx bench static")
                        .size(kWidth, kHeight)
                        .window_size(kWidth, kHeight)
                        .background(kPage)
                        .font("Inter-SemiBold.ttf", kFontWeight)
                        .view(view),
                    argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
