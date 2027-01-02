#include <cstdint>
#include <cstdio>
#include <exception>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * One scene per paint primitive (border, per-corner radius, gradient, shadow, opacity), one with
 * all of them together, and four for clips and transforms (clip, clip-nested, clip-transform,
 * transform). tools/e2e/paint-lab.test.ts draws each at 1x and 2x, checks pixels at fixed
 * points and compares the pictures with the goldens in tools/e2e/fixtures/paint-lab. The Solid twin
 * (examples/paint-lab/app.tsx) draws the same scenes for the browser. Keys and numbers here and
 * there must agree: the wasm test compares the two renderers' pictures byte for byte.
 */
constexpr scx::Color kPage = scx::unpack_rgba8(0x1b1d22ff);
constexpr scx::Color kLight = scx::unpack_rgba8(0xe6e6e6ff);
constexpr scx::Color kBlue = scx::unpack_rgba8(0x3b82f6ff);
constexpr scx::Color kRed = scx::unpack_rgba8(0xff0000ff);
constexpr scx::Color kGreen = scx::unpack_rgba8(0x22c55eff);
constexpr scx::Color kAmber = scx::unpack_rgba8(0xf59e0bff);
constexpr scx::Color kWhite = scx::unpack_rgba8(0xffffffff);
constexpr scx::Color kBlack = scx::unpack_rgba8(0x000000ff);
constexpr scx::Color kRedHalf = scx::unpack_rgba8(0xff000080);
constexpr scx::Color kBlueClear = scx::unpack_rgba8(0x0000ff00);
constexpr scx::Color kBlackSoft = scx::unpack_rgba8(0x000000b3);
constexpr scx::Color kPanel = scx::unpack_rgba8(0x2a2d35ff);

constexpr float kWidth = 320;
constexpr float kHeight = 240;

enum class Scene : std::uint8_t {
  kBorder,
  kRadius,
  kGradient,
  kShadow,
  kOpacity,
  kCombined,
  kEdges,
  kAlpha,
  kZero,
  kZeroReference,
  kClip,
  kClipNested,
  kClipTransform,
  kTransform,
};

struct State {
  Scene scene = Scene::kBorder;
};

scx::tree::Element page(scx::Color color) {
  return scx::tree::col().key("page").w_full().h_full().center().gap(16).fill(color);
}

scx::tree::Element swatch(const char* key, float width, float height) {
  return scx::tree::el().key(key).size(width, height);
}

/** One 120 point box: a blue fill inside an 8 point red border. The probes read both. */
scx::tree::Element border_scene() {
  return page(kPage).child(swatch("box", 120, 120).fill(kBlue).border(8, kRed).radius(0));
}

/** Four boxes whose corners differ, and one whose radius is far bigger than the box. */
scx::tree::Element radius_scene() {
  auto top = scx::tree::row().key("top").gap(16);
  auto bottom = scx::tree::row().key("bottom").gap(16);

  top = std::move(top)
            .child(swatch("tl", 64, 64).fill(kBlue).radii(32, 0, 0, 0))
            .child(swatch("tr", 64, 64).fill(kGreen).radii(0, 32, 0, 0))
            .child(swatch("br", 64, 64).fill(kAmber).radii(0, 0, 32, 0))
            .child(swatch("bl", 64, 64).fill(kRed).radii(0, 0, 0, 32));

  bottom = std::move(bottom)
               .child(swatch("pill", 100, 40).fill(kBlue).radius(1000))
               .child(swatch("mixed", 64, 40).fill(kGreen).radius(8).radii(20, 4, 20, 4))
               .child(swatch("ring", 40, 40).radius(20).border(4, kAmber));

  return page(kPage).child(std::move(top)).child(std::move(bottom));
}

/** Left to right, top to bottom, a diagonal, and a hard stop. */
scx::tree::Element gradient_scene() {
  auto top = scx::tree::row().key("top").gap(16);
  auto bottom = scx::tree::row().key("bottom").gap(16);

  top = std::move(top)
            .child(swatch("across", 130, 70).fill(kBlue).gradient(kRed, 90).radius(8))
            .child(swatch("down", 130, 70).fill(kBlack).gradient(kWhite, 180).radius(8));

  bottom = std::move(bottom)
               .child(swatch("diagonal", 130, 70).fill(kGreen).gradient(kAmber, 135).radius(8))
               .child(swatch("hard", 130, 70).fill(kBlue).gradient(kRed, 90, 0.5F, 0.5F).radius(8));

  return page(kPage).child(std::move(top)).child(std::move(bottom));
}

/** A box on a light page, its shadow centered under it: the pixels below it must fade outward. */
scx::tree::Element shadow_scene() {
  return page(kLight).child(
      swatch("box", 100, 80).fill(kWhite).radius(12).shadow(0, 0, 24, 0, kBlack));
}

/** Parent at half, child at half: the child draws at a quarter over the page. */
scx::tree::Element opacity_scene() {
  auto inner = swatch("inner", 60, 60).fill(kRed).opacity(0.5F);
  auto outer = swatch("outer", 120, 120).fill(kBlue).opacity(0.5F).center().child(std::move(inner));

  return page(kLight).child(std::move(outer));
}

scx::tree::Element combined_scene() {
  auto label = scx::tree::text("Paint lab")
                   .key("label")
                   .font_size(18)
                   .font_weight(600)
                   .line_height(24)
                   .color(kWhite);

  auto card = swatch("card", 220, 130)
                  .fill(kBlue)
                  .gradient(kGreen, 135)
                  .radii(24, 8, 24, 8)
                  .border(3, kWhite)
                  .shadow(0, 8, 24, 0, kBlackSoft)
                  .opacity(0.9F)
                  .center()
                  .child(std::move(label));

  return page(kPage).child(std::move(card));
}

/**
 * The cases tools/e2e/paint-lab.test.ts names in engine/gpu/README.md: a border wider than half the
 * box, a radius far above half a side, equal gradient stops, a shadow with blur 0 and an offset.
 */
scx::tree::Element edges_scene() {
  auto top = scx::tree::row().key("top").gap(20);
  auto bottom = scx::tree::row().key("bottom").gap(20);

  top = std::move(top)
            .child(swatch("wide", 20, 20).fill(kBlue).border(30, kRed))
            .child(swatch("circle", 40, 40).fill(kGreen).radius(500))
            .child(swatch("stops", 80, 40).fill(kBlue).gradient(kRed, 90, 0.5F, 0.5F))
            .child(swatch("backwards", 60, 40).fill(kBlue).gradient(kRed, 90, 0.8F, 0.2F));

  bottom =
      std::move(bottom).child(swatch("hard", 60, 40).fill(kWhite).shadow(12, 12, 0, 0, kBlack));

  return page(kLight).child(std::move(top)).child(std::move(bottom));
}

/** Translucent colors over white and black, for the blend checks. */
scx::tree::Element alpha_scene() {
  auto top = scx::tree::row().key("top").gap(20);
  auto dark = scx::tree::col().key("dark").w_full().center().fill(kBlack).height(80);

  top = std::move(top)
            .child(swatch("half", 60, 60).fill(kRedHalf))
            .child(swatch("fade", 120, 60).fill(kRed).gradient(kBlueClear, 90));

  dark = std::move(dark).child(swatch("edge", 60.5F, 40.5F).fill(kWhite).radius(10));

  return page(kWhite).child(std::move(top)).child(std::move(dark));
}

/** Boxes with no area, a shadow with no area, and a box shrunk to nothing by its negative spread.
 */
scx::tree::Element zero_scene(bool with_zero) {
  auto stage = scx::tree::row().key("stage").gap(20).child(swatch("real", 60, 60).fill(kBlue));

  if (with_zero) {
    stage = std::move(stage)
                .child(swatch("empty", 0, 0).fill(kRed).border(4, kGreen).absolute(100, 10))
                .child(swatch("thin", 0, 40)
                           .fill(kRed)
                           .border(4, kGreen)
                           .shadow(4, 4, 8, 0, kBlack)
                           .absolute(120, 10))
                .child(swatch("spent", 20, 20).shadow(0, 0, 4, -12, kBlack).absolute(140, 10));
  }

  return page(kLight).child(std::move(stage));
}

/**
 * Clips (M3). `clipbox` clips a wide red bar and a long line of text to its rounded box; `round` is
 * a circle that clips an amber bar; `plain` clips nothing, so its red child spills past it.
 */
scx::tree::Element clip_scene() {
  auto label = scx::tree::text("Clipped text runs past the box")
                   .key("label")
                   .font_size(18)
                   .font_weight(600)
                   .color(kWhite)
                   .text_wrap(scx::tree::TextWrap::kNone)
                   .absolute(10, 60);

  auto clipbox = swatch("clipbox", 140, 100)
                     .fill(kBlue)
                     .radius(16)
                     .clip()
                     .absolute(20, 20)
                     .child(swatch("inner", 200, 40).fill(kRed).absolute(-30, 10))
                     .child(std::move(label));

  auto round = swatch("round", 80, 80)
                   .fill(kGreen)
                   .radius(1000)
                   .clip()
                   .absolute(200, 20)
                   .child(swatch("bar", 120, 40).fill(kAmber).absolute(-20, 20));

  auto plain = swatch("plain", 60, 60)
                   .fill(kBlue)
                   .absolute(20, 150)
                   .child(swatch("spill", 100, 20).fill(kRed).absolute(10, 20));

  return page(kPage).child(std::move(clipbox)).child(std::move(round)).child(std::move(plain));
}

/**
 * Nested clips intersect. `inner` pokes out of `outer` and only the part inside both shows;
 * `nowhere` lies wholly outside `outer`, so neither it nor its child `ghost` can be seen or hit.
 */
scx::tree::Element clip_nested_scene() {
  auto inner = swatch("inner", 120, 100)
                   .fill(kGreen)
                   .clip()
                   .absolute(100, 10)
                   .child(swatch("deep", 60, 200).fill(kAmber).absolute(-20, -20));

  auto nowhere = swatch("nowhere", 40, 40)
                     .fill(kBlue)
                     .clip()
                     .absolute(200, 10)
                     .child(swatch("ghost", 40, 40).fill(kRed).absolute(0, 0));

  auto outer = swatch("outer", 160, 120)
                   .fill(kPanel)
                   .clip()
                   .absolute(20, 20)
                   .child(std::move(inner))
                   .child(std::move(nowhere));

  return page(kPage).child(std::move(outer));
}

/**
 * A clip on a translated and scaled parent: the box is 100 by 80 at (30, 40), moved by (20, 10) and
 * scaled by 1.5 about its center, so it covers x 25 to 175 and y 30 to 150. `stripe` is far wider
 * than the box and shows only inside it.
 */
scx::tree::Element clip_transform_scene() {
  auto label = scx::tree::text("Moved and scaled")
                   .key("label")
                   .font_size(14)
                   .font_weight(600)
                   .color(kWhite)
                   .text_wrap(scx::tree::TextWrap::kNone)
                   .absolute(5, 5);

  auto clipbox = swatch("clipbox", 100, 80)
                     .fill(kPanel)
                     .clip()
                     .absolute(30, 40)
                     .translate(20, 10)
                     .scale(1.5F)
                     .child(swatch("stripe", 300, 20).fill(kBlue).absolute(-100, 30))
                     .child(std::move(label));

  return page(kPage).child(std::move(clipbox));
}

/**
 * Scale and translate on boxes that stay in layout: `flip` is mirrored, `flipl` and `flipr` are
 * the same line mirrored and not, `zero` has a scale of 0, `big` grows from its corner, `a1` and
 * `a2` share an edge, `wide` scales unevenly, `moved` is translated, `over` covers part of `under`.
 */
scx::tree::Element transform_scene() {
  const auto line = [](const char* key, float x) {
    return scx::tree::text("Flip me")
        .key(key)
        .size(100, 30)
        .font_size(20)
        .font_weight(600)
        .color(kWhite)
        .absolute(x, 90);
  };

  return page(kPage)
      .child(
          swatch("flip", 100, 50).fill(kBlue).radii(20, 0, 0, 0).absolute(20, 20).scale_xy(-1, 1))
      .child(line("flipl", 20).scale_xy(-1, 1))
      .child(line("flipr", 180))
      .child(swatch("zero", 60, 40)
                 .fill(kRed)
                 .absolute(150, 20)
                 .scale(0)
                 .child(swatch("zerokid", 20, 20).fill(kGreen)))
      .child(swatch("big", 30, 30).fill(kAmber).absolute(230, 20).scale(2).origin(0, 0))
      .child(swatch("a1", 30, 30).fill(kGreen).absolute(20, 140))
      .child(swatch("a2", 30, 30).fill(kRed).absolute(50, 140))
      .child(swatch("wide", 30, 20).fill(kBlue).absolute(100, 140).scale_xy(2, 0.5F))
      .child(swatch("moved", 40, 40).fill(kGreen).absolute(180, 140).translate(30, -10))
      .child(swatch("under", 60, 40).fill(kBlue).absolute(20, 190))
      .child(swatch("over", 60, 30).fill(kRed).absolute(50, 200));
}

scx::tree::Element view(const State& state) {
  switch (state.scene) {
    case Scene::kBorder:
      return border_scene();
    case Scene::kRadius:
      return radius_scene();
    case Scene::kGradient:
      return gradient_scene();
    case Scene::kShadow:
      return shadow_scene();
    case Scene::kOpacity:
      return opacity_scene();
    case Scene::kCombined:
      return combined_scene();
    case Scene::kEdges:
      return edges_scene();
    case Scene::kAlpha:
      return alpha_scene();
    case Scene::kZero:
      return zero_scene(true);
    case Scene::kZeroReference:
      return zero_scene(false);
    case Scene::kClip:
      return clip_scene();
    case Scene::kClipNested:
      return clip_nested_scene();
    case Scene::kClipTransform:
      return clip_transform_scene();
    case Scene::kTransform:
      return transform_scene();
  }

  return border_scene();
}

}  // namespace

int main(int argc, char** argv) {
  try {
    const auto pick = [](Scene scene) { return [scene](State& state) { state.scene = scene; }; };

    return scx::run(scx::AppSpec<State>("scx-paint-lab")
                        .title("scx paint lab")
                        .size(kWidth, kHeight)
                        .window_size(kWidth, kHeight)
                        .background(kPage)
                        .font("Inter-SemiBold.ttf", 600)
                        .view(view)
                        .scene("border", pick(Scene::kBorder))
                        .scene("radius", pick(Scene::kRadius))
                        .scene("gradient", pick(Scene::kGradient))
                        .scene("shadow", pick(Scene::kShadow))
                        .scene("opacity", pick(Scene::kOpacity))
                        .scene("combined", pick(Scene::kCombined))
                        .scene("edges", pick(Scene::kEdges))
                        .scene("alpha", pick(Scene::kAlpha))
                        .scene("zero", pick(Scene::kZero))
                        .scene("zero-ref", pick(Scene::kZeroReference))
                        .scene("clip", pick(Scene::kClip))
                        .scene("clip-nested", pick(Scene::kClipNested))
                        .scene("clip-transform", pick(Scene::kClipTransform))
                        .scene("transform", pick(Scene::kTransform)),
                    argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
