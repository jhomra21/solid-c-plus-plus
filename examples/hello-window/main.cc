#include <cstdio>
#include <iostream>
#include <span>

#include "hello_app.h"
#include "options.h"
#include "scx/platform/run_loop.h"

namespace {

scx::platform::WindowSpec window_spec() {
  return {.title = "scx hello window", .width = 800, .height = 500};
}

int run(std::span<const char* const> args) {
  auto options = scx::hello::parse_options(args);

  if (!options) {
    std::cerr << "scx-hello-window: " << options.error() << '\n';

    return 2;
  }

  auto font = scx::text::FontEngine::load(options->font);

  if (!font) {
    std::cerr << "scx-hello-window: " << font.error() << '\n';

    return 1;
  }

  auto window = scx::platform::create_window(window_spec());

  if (!window) {
    std::cerr << "scx-hello-window: " << window.error() << '\n';

    return 1;
  }

  auto renderer =
      scx::gpu::Renderer::create((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) {
    std::cerr << "scx-hello-window: " << renderer.error() << '\n';

    return 1;
  }

  const scx::gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << "scx-hello-window: adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  scx::hello::HelloApp app(std::move(*options), std::move(*renderer), std::move(*font));

  scx::platform::run(**window, app);

  return app.exit_code();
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
