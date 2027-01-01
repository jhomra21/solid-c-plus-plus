#include <cstdio>
#include <exception>

#include "scx/js_app.h"
#include "test_services.h"

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-services-lab",
            .snap_size = {.width = 320, .height = 200},
            .background = scx::unpack_rgba8(0x121314ff),
            .fonts =
                {
                    {.file = "Inter-Regular.ttf", .weight = 400},
                    {.file = "Inter-SemiBold.ttf", .weight = 600},
                },
            .services = scx::services_lab::add_services,
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
