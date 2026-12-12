#include <cstdio>
#include <exception>
#include <iostream>
#include <span>

#include "options.h"
#include "scx/core/startup_trace.h"
#include "scx/platform/run_loop.h"
#include "solid_app.h"

namespace {

int run_windowed(scx::hello_solid::Options options) {
  scx::startup::mark("main");
  // The GPU driver takes about 100 ms to load: start it before anything else, join it before
  // painting (D-42).
  scx::gpu::RendererStart gpu_start;
  auto font = scx::hello_solid::load_font(options);

  if (!font) {
    std::cerr << "scx-hello-solid: " << font.error() << '\n';

    return 1;
  }

  scx::startup::mark("font_loaded");
  // V8 starts and the bundle runs here, while the GPU worker is still setting up the device.
  auto js = scx::hello_solid::make_app(options);
  std::string load_error;

  if (!js || !(*js)->load(load_error)) {
    std::cerr << "scx-hello-solid: " << (js ? load_error : js.error()) << '\n';

    return 1;
  }

  scx::startup::mark("js_app_ready");

  // Created hidden: the window is shown after its first frame is presented (D-42).
  auto window = scx::platform::create_window({
      .title = "scx hello solid",
      .width = options.width,
      .height = options.height,
      .visible = false,
  });

  if (!window) {
    std::cerr << "scx-hello-solid: " << window.error() << '\n';

    return 1;
  }

  scx::startup::mark("window_created");

  auto renderer = gpu_start.finish((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) {
    std::cerr << "scx-hello-solid: " << renderer.error() << '\n';

    return 1;
  }

  scx::startup::mark("renderer_created");

  scx::hello_solid::SolidApp app(std::move(options), std::move(*renderer), std::move(*font),
                                 std::move(*js));

  app.ready(**window);
  scx::startup::mark("scene_built");
  scx::platform::run(**window, app);

  return app.exit_code();
}

int run(std::span<const char* const> args) {
  auto options = scx::hello_solid::parse_options(args);

  if (!options) {
    std::cerr << "scx-hello-solid: " << options.error() << '\n';

    return 2;
  }

  if (options->headless()) return scx::hello_solid::run_headless(*options);

  return run_windowed(std::move(*options));
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> args(argv + 1, static_cast<std::size_t>(argc - 1));

    return run(args);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
