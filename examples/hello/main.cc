#include <cstdio>
#include <exception>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * The colors and the title style are the tokens of schema/tokens.json (scx::tok, generated into
 * engine/core/include/scx/core/tokens.h): Rune's dark theme (crates/rune-core/src/tok.rs,
 * theme(true) and accent(0, true)), as the 8-bit sRGB values Rune's own renderer resolves its OKLCH
 * values to. Its
 * `--tree` dump of examples/hello at commit 9370c30d reports exactly these fills
 * (artifacts/bench/rune/hello-default-x1.tree.json). tools/e2e/hello.test.ts checks them again.
 */
constexpr scx::Color kBackground = scx::tok::kDark.bg;

constexpr float kSwitchWidth = 38;
constexpr float kSwitchHeight = 22;
constexpr float kKnobSize = 18;
constexpr float kKnobOffLeft = 2;
constexpr float kKnobOnLeft = 18;
constexpr float kKnobTop = 2;
constexpr float kGap = 16;

/**
 * Rune's snapshot is 320x200 points. Its live window is 420x400: winit clamps the inner size up to
 * Rune's DEFAULT_MIN_SIZE = (420, 400) (crates/rune/src/window/spec/options.rs:8 and :150, applied
 * with with_min_inner_size at :179).
 */
constexpr float kSnapWidth = 320;
constexpr float kSnapHeight = 200;
constexpr float kWindowWidth = 420;
constexpr float kWindowHeight = 400;

struct State {
  bool on = false;
};

/** Rune's SNAPPY motion token. Phase 1 stores it and the knob jumps (D-57, Q1). */
constexpr std::uint32_t kSnappy = 1;

/** examples/hello/src/main.rs, `view`, lines 14 to 27. */
scx::tree::Element view(const State& state, const scx::Cx<State>& cx) {
  const bool on = state.on;

  auto knob = scx::tree::el()
                  .key("knob")
                  .size(kKnobSize, kKnobSize)
                  .radius(kKnobSize / 2)
                  .fill(scx::tok::kDark.knob)
                  .absolute(on ? kKnobOnLeft : kKnobOffLeft, kKnobTop)
                  .motion(kSnappy);

  auto toggle = scx::tree::el()
                    .key("switch")
                    .size(kSwitchWidth, kSwitchHeight)
                    .radius(kSwitchHeight / 2)
                    .fill(on ? scx::tok::kAccentDark : scx::tok::kDark.control_off)
                    .on_press(cx.handler([](State& next) { next.on = !next.on; }))
                    .child(std::move(knob));

  auto title = scx::tree::text(on ? "Lights on" : "Lights off")
                   .key("title")
                   .font(scx::tok::type::kTitle)
                   .color(scx::tok::kDark.text);

  return scx::tree::col()
      .key("page")
      .w_full()
      .h_full()
      .center()
      .gap(kGap)
      .fill(kBackground)
      .child(std::move(title))
      .child(std::move(toggle));
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::AppSpec<State>("scx-hello")
            .title("scx hello")
            .size(kSnapWidth, kSnapHeight)
            .window_size(kWindowWidth, kWindowHeight)
            .background(kBackground)
            .font("Inter-SemiBold.ttf", static_cast<std::uint32_t>(scx::tok::type::kTitle.weight))
            .view(view)
            .scene("off", [](State& state) { state.on = false; })
            .scene("on", [](State& state) { state.on = true; }),
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
