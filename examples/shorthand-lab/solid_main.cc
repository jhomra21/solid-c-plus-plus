#include <cstdio>
#include <exception>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/js_app.h"

namespace {

/** The index scxLaunch.scene carries: the position of the name in `.scenes`. */
int scene_index(std::string_view scene) {
  if (scene == "size-width") return 1;

  if (scene == "width-size") return 2;

  return scene == "text" ? 3 : 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-shorthand-lab-solid",
            .title = "scx shorthand lab solid",
            .snap_size = {.width = 320, .height = 200},
            .window_size = scx::LogicalSize{.width = 320, .height = 200},
            .fonts = {{.file = "Inter-SemiBold.ttf", .weight = 600}},
            .bundle = SCX_DEFAULT_BUNDLE_PATH,
            .op_words = 2048,
            .string_bytes = 8192,
            .scenes = {"all", "size-width", "width-size", "text"},
            .launch =
                [](std::string_view scene) {
                  return std::vector<std::pair<std::string, scx::js::Value>>{
                      {"scene", scx::js::Value::number(scene_index(scene))},
                  };
                },
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
