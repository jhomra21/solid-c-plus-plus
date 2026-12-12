#include <cstdio>
#include <exception>
#include <iostream>
#include <span>

#include "app.h"
#include "options.h"

namespace {

int run(std::span<const char* const> args) {
  auto options = scx::stress_daw::parse_options(args);

  if (!options) {
    std::cerr << "scx-stress-daw: " << options.error() << '\n';

    return 2;
  }

  if (options->headless) {
    if (!options->snap && !options->tree && !options->measures()) {
      std::cerr << "scx-stress-daw: --headless needs --snap, --tree, --bench or --stall-test\n";

      return 2;
    }

    return scx::stress_daw::run_headless(*options);
  }

  return scx::stress_daw::run_windowed(*options);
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
