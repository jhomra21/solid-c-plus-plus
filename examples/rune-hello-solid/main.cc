#include <cstdio>
#include <exception>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/js_app.h"

// Rune's hello opens a 420x400 window although its AppSpec says 320x200: winit clamps the inner
// size up to Rune's default minimum, DEFAULT_MIN_SIZE = (420, 400)
// (crates/rune/src/window/spec/options.rs:8 and :150, applied with with_min_inner_size at :179).
// Rune's --snap renders at the AppSpec size. These are the same two sizes here.
int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-rune-hello-solid",
            .title = "scx rune-hello-solid",
            .snap_size = {.width = 320, .height = 200},
            .window_size = scx::LogicalSize{.width = 420, .height = 400},
            .background = scx::unpack_rgba8(0x121314ff),
            .fonts = {{.file = "Inter-SemiBold.ttf", .weight = 600}},
            .bundle = SCX_DEFAULT_BUNDLE_PATH,
            // The same op buffer sizes as the C++ twin, so the benchmark compares like with like.
            .op_words = 2048,
            .string_bytes = 8192,
            .scenes = {"off", "on"},
            .launch =
                [](std::string_view scene) {
                  return std::vector<std::pair<std::string, scx::js::Value>>{
                      {"on", scx::js::Value::number(scene == "on" ? 1 : 0)},
                  };
                },
            .update_function = "scxApp.toggle",
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
