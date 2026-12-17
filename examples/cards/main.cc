#include <cstdio>
#include <exception>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * The scene of M2's hello-tree, on scx::run: a header bar, a row of three cards (different fills
 * and radii, each with a label) and a badge laid over the first card. cards-solid is its Solid
 * twin (the keys, sizes and colors are the same, so the two trees compare node for node), and
 * tools/e2e/cards.test.ts holds the hand-computed layout, the pixel probes and the chunked op
 * buffer check that hello-tree's test had.
 */
constexpr scx::Color kBackground = scx::rgb(0x16181d);

struct State {};

scx::tree::Element card(const char* key, const char* label, std::uint32_t fill, float radius) {
  return scx::tree::el()
      .key(key)
      .size(180, 200)
      .fill(scx::rgb(fill))
      .radius(radius)
      .padding(12)
      .child(scx::tree::text(label).font_size(18).color(scx::rgb(0xffffff)));
}

scx::tree::Element header() {
  return scx::tree::row()
      .key("header")
      .height(56)
      .fill(scx::rgb(0x1f2937))
      .padding(16)
      .child(scx::tree::text("scx hello-tree").font_size(22).color(scx::rgb(0xffffff)));
}

scx::tree::Element cards() {
  return scx::tree::row()
      .key("cards")
      .gap(16)
      .padding(16)
      .child(card("card-blue", "Blue", 0x3b82f6, 8))
      .child(card("card-green", "Green", 0x22c55e, 32))
      .child(card("card-orange", "Orange", 0xf97316, 0));
}

scx::tree::Element badge() {
  return scx::tree::el()
      .key("badge")
      .size(56, 28)
      .fill(scx::rgb(0xef4444))
      .radius(14)
      .absolute(150, 100)
      .center()
      .child(scx::tree::text("NEW").font_size(14).color(scx::rgb(0xffffff)));
}

scx::tree::Element view(const State& /*state*/, const scx::Cx<State>& /*cx*/) {
  return scx::tree::col().key("page").w_full().h_full().child(header()).child(cards()).child(
      badge());
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return scx::run(scx::AppSpec<State>("scx-cards")
                        .title("scx cards")
                        .size(640, 400)
                        .background(kBackground)
                        .font("Inter-Regular.ttf", 400)
                        .view(view),
                    argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
