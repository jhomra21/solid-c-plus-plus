#include <cstdio>
#include <exception>

#include "scx/js_app.h"

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-hello-solid",
            .title = "scx hello solid",
            .snap_size = {.width = 640, .height = 400},
            .background = scx::rgb(0x16181d),
            .fonts = {{.file = "Inter-Regular.ttf", .weight = 400}},
            .atlas_side = 1024,
            .bundle = SCX_DEFAULT_BUNDLE_PATH,
            .update_function = "scxApp.update",
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
