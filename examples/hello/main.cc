#include <cstdio>
#include <exception>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * Rune's dark theme (crates/rune-core/src/tok.rs, theme(true), lines 171 to 183, and accent(0,
 * true), lines 215 to 218) is written in OKLCH. These are the 8-bit sRGB values Rune's own renderer
 * resolves them to; its `--tree` dump of examples/hello at commit 9370c30d reports exactly these
 * fills (artifacts/bench/rune/hello-default-x1.tree.json). tools/e2e/hello.test.ts checks them
 * again.
 */
/** bg: oklch(0.185, 0.004, 265). tok.rs:174 */
constexpr scx::Color kBackground = scx::unpack_rgba8(0x121314ff);

/** text: oklch(0.955, 0.003, 265). tok.rs:177 */
constexpr scx::Color kText = scx::unpack_rgba8(0xeff0f2ff);

/** control_off: oklcha(1, 0, 0, 0.085), white at 8.5%. tok.rs:181 */
constexpr scx::Color kControlOff = scx::unpack_rgba8(0xffffff16);

/** knob: oklch(0.985, 0, 0). tok.rs:183 */
constexpr scx::Color kKnob = scx::unpack_rgba8(0xfafafaff);

/** accent(0, true): oklch(0.66, 0.17, 256). tok.rs:216 and 218 */
constexpr scx::Color kAccent = scx::unpack_rgba8(0x4392f7ff);

/** type_::TITLE: 13 points, weight 600 (tok.rs:141). Rune's line height is 1.25 times the size. */
constexpr float kTitleSize = 13;
constexpr float kTitleWeight = 600;
constexpr std::uint32_t kTitleFontWeight = 600;
constexpr float kTitleLineHeight = 16.25F;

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
                  .fill(kKnob)
                  .absolute(on ? kKnobOnLeft : kKnobOffLeft, kKnobTop)
                  .motion(kSnappy);

  auto toggle = scx::tree::el()
                    .key("switch")
                    .size(kSwitchWidth, kSwitchHeight)
                    .radius(kSwitchHeight / 2)
                    .fill(on ? kAccent : kControlOff)
                    .on_press(cx.handler([](State& next) { next.on = !next.on; }))
                    .child(std::move(knob));

  auto title = scx::tree::text(on ? "Lights on" : "Lights off")
                   .key("title")
                   .font_size(kTitleSize)
                   .font_weight(kTitleWeight)
                   .line_height(kTitleLineHeight)
                   .color(kText);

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
    return scx::run(scx::AppSpec<State>("scx-hello")
                        .title("scx hello")
                        .size(kSnapWidth, kSnapHeight)
                        .window_size(kWindowWidth, kWindowHeight)
                        .background(kBackground)
                        .font("Inter-SemiBold.ttf", kTitleFontWeight)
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
