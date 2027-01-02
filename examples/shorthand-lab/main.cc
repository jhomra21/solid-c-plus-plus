#include <cstdio>
#include <exception>
#include <string_view>
#include <utility>

#include "cases.h"
#include "scx/scx.h"

namespace {

/**
 * One element per style shorthand, each built with the C++ builder from the table's own example
 * arguments (cases.h is generated from schema/shorthands.json). The scene "all" holds them all as
 * children of a page; "size-width" and "width-size" set a shorthand and the prop it expands to on
 * one node in the two orders (the last write wins). "text" has one text for each prop that only a
 * text takes. tools/e2e/shorthands.test.ts and text-wrap.test.ts dump the tree and compare it with
 * the Solid twin's (app.tsx), which writes the same elements as TS styles.
 */
enum class Scene : std::uint8_t { kAll, kSizeWidth, kWidthSize, kText };

struct State {
  Scene scene = Scene::kAll;
};

scx::tree::Element all_scene() {
  auto page = scx::tree::col().key("page");

  for (const auto& entry : shorthand_lab::kCases) {
    page = std::move(page).child(entry.apply(scx::tree::el().key(entry.name)));
  }

  return page;
}

scx::tree::Element order_scene(bool shorthand_first) {
  auto box = scx::tree::el().key("box");

  box = shorthand_first ? std::move(box).size(38, 22).width(50)
                        : std::move(box).width(50).size(38, 22);

  return scx::tree::col().key("page").child(std::move(box));
}

scx::tree::Element text_scene() {
  const auto words = [](std::string_view key) {
    return scx::tree::text("The quick brown fox jumps over the lazy dog").key(key);
  };

  return scx::tree::col()
      .key("page")
      .width(120)
      .child(words("wrap").text_wrap(scx::tree::TextWrap::kWrap))
      .child(words("none").text_wrap(scx::tree::TextWrap::kNone))
      .child(words("start").text_align(scx::tree::TextAlign::kStart))
      .child(words("end").text_align(scx::tree::TextAlign::kEnd))
      .child(words("left").text_align(scx::tree::TextAlign::kLeft))
      .child(words("right").text_align(scx::tree::TextAlign::kRight))
      .child(words("center").text_align(scx::tree::TextAlign::kCenter))
      .child(words("lines").max_lines(2))
      .child(words("clip").max_lines(1).text_overflow(scx::tree::TextOverflow::kClip))
      .child(words("ellipsis").max_lines(2).text_overflow(scx::tree::TextOverflow::kEllipsis))
      .child(words("auto").text_direction(scx::tree::Direction::kAuto))
      .child(words("ltr").text_direction(scx::tree::Direction::kLtr))
      .child(words("rtl").text_direction(scx::tree::Direction::kRtl));
}

scx::tree::Element view(const State& state) {
  switch (state.scene) {
    case Scene::kAll:
      return all_scene();
    case Scene::kSizeWidth:
      return order_scene(true);
    case Scene::kWidthSize:
      return order_scene(false);
    case Scene::kText:
      return text_scene();
  }

  return all_scene();
}

}  // namespace

int main(int argc, char** argv) {
  try {
    const auto pick = [](Scene scene) { return [scene](State& state) { state.scene = scene; }; };

    return scx::run(scx::AppSpec<State>("scx-shorthand-lab")
                        .title("scx shorthand lab")
                        .size(320, 200)
                        .window_size(320, 200)
                        .font("Inter-SemiBold.ttf", 600)
                        .view(view)
                        .scene("all", pick(Scene::kAll))
                        .scene("size-width", pick(Scene::kSizeWidth))
                        .scene("width-size", pick(Scene::kWidthSize))
                        .scene("text", pick(Scene::kText)),
                    argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
