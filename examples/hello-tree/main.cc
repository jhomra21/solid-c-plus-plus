#include <cstdio>
#include <exception>
#include <iostream>
#include <span>

#include "options.h"
#include "scx/platform/run_loop.h"
#include "tree_app.h"

namespace {

int run_windowed(scx::hello_tree::Options options) {
  auto font = scx::text::FontEngine::load(options.font);

  if (!font) {
    std::cerr << "scx-hello-tree: " << font.error() << '\n';

    return 1;
  }

  auto window = scx::platform::create_window(
      {.title = "scx hello tree", .width = options.width, .height = options.height});

  if (!window) {
    std::cerr << "scx-hello-tree: " << window.error() << '\n';

    return 1;
  }

  auto renderer =
      scx::gpu::Renderer::create((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) {
    std::cerr << "scx-hello-tree: " << renderer.error() << '\n';

    return 1;
  }

  scx::hello_tree::TreeApp app(std::move(options), std::move(*renderer), std::move(*font));
  std::string error;

  if (!app.ready(**window, error)) {
    std::cerr << "scx-hello-tree: " << error << '\n';

    return 1;
  }

  scx::platform::run(**window, app);

  return app.exit_code();
}

int run(std::span<const char* const> args) {
  auto options = scx::hello_tree::parse_options(args);

  if (!options) {
    std::cerr << "scx-hello-tree: " << options.error() << '\n';

    return 2;
  }

  if (options->headless()) return scx::hello_tree::run_headless(*options);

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
