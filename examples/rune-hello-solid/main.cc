#include <cstdio>
#include <exception>
#include <iostream>
#include <span>

#include "app.h"
#include "options.h"
#include "scx/core/startup_trace.h"
#include "scx/platform/run_loop.h"

namespace {

int run_windowed(scx::rune_hello_solid::Options options) {
  scx::startup::mark("main");
  // The GPU driver takes about 100 ms to load: start it before anything else, join it before
  // painting.
  scx::gpu::RendererStart gpu_start;
  auto font = scx::rune_hello_solid::load_font(options);
  scx::startup::mark("font_loaded");

  if (!font) {
    std::cerr << "scx-rune-hello-solid: " << font.error() << '\n';

    return 1;
  }

  // V8 starts and the bundle runs here, while the GPU worker is still setting up the device.
  auto js = scx::rune_hello_solid::make_app(options);
  std::string load_error;

  if (!js || !(*js)->load(load_error)) {
    std::cerr << "scx-rune-hello-solid: " << (js ? load_error : js.error()) << '\n';

    return 1;
  }

  scx::startup::mark("js_app_ready");

  const scx::rune_hello_solid::LogicalSize size = options.logical_size();

  auto window = scx::platform::create_window({
      .title = options.title,
      .width = size.width,
      .height = size.height,
      .visible = options.show_early,
  });

  if (!window) {
    std::cerr << "scx-rune-hello-solid: " << window.error() << '\n';

    return 1;
  }

  scx::startup::mark("window_created");

  auto renderer = gpu_start.finish((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) {
    std::cerr << "scx-rune-hello-solid: " << renderer.error() << '\n';

    return 1;
  }

  scx::startup::mark("renderer_created");
  const scx::gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << "scx-rune-hello-solid: adapter " << adapter.description << " (" << adapter.kind
            << ", " << adapter.backend << ")\n";

  scx::rune_hello_solid::RuneHelloSolidApp app(std::move(options), std::move(*renderer),
                                               std::move(*font), std::move(*js));

  std::string error;

  if (!app.ready(**window, error)) {
    std::cerr << "scx-rune-hello-solid: " << error << '\n';

    return 1;
  }

  scx::startup::mark("scene_built");
  scx::platform::run(**window, app);

  return app.exit_code();
}

int run(std::span<const char* const> args) {
  auto options = scx::rune_hello_solid::parse_options(args);

  if (!options) {
    std::cerr << "scx-rune-hello-solid: " << options.error() << '\n';

    return 2;
  }

  if (options->headless()) return scx::rune_hello_solid::run_headless(*options);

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
