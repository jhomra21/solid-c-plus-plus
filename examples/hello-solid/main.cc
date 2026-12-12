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

  auto font = scx::text::FontEngine::load(options.font);

  if (!font) {
    std::cerr << "scx-hello-solid: " << font.error() << '\n';

    return 1;
  }

  auto window = scx::platform::create_window(
      {.title = "scx hello solid", .width = options.width, .height = options.height});

  if (!window) {
    std::cerr << "scx-hello-solid: " << window.error() << '\n';

    return 1;
  }

  scx::startup::mark("window_created");

  auto renderer =
      scx::gpu::Renderer::create((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) {
    std::cerr << "scx-hello-solid: " << renderer.error() << '\n';

    return 1;
  }

  scx::hello_solid::SolidApp app(std::move(options), std::move(*renderer), std::move(*font));
  std::string error;

  if (!app.ready(**window, error)) {
    std::cerr << "scx-hello-solid: " << error << '\n';

    return 1;
  }

  scx::startup::mark("js_app_ready");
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
