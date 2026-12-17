#include <cstdio>
#include <exception>

#include "scx/js_app.h"

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-app",
            .title = "scx",
            .snap_size = {.width = 800, .height = 600},
            .background = scx::unpack_rgba8(0x121314ff),
            .fonts =
                {
                    {.file = "Inter-Regular.ttf", .weight = 400},
                    {.file = "Inter-SemiBold.ttf", .weight = 600},
                },
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
