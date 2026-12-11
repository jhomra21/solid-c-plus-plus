#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>
#include <vector>

namespace scx::hello {

/** A point in logical coordinates. */
struct Probe {
  float x = 0;
  float y = 0;
};

struct Options {
  /** Render this many frames, then exit. Zero runs until the window is closed. */
  std::uint32_t frames = 0;
  std::optional<std::filesystem::path> screenshot;
  std::vector<Probe> probes;
  std::filesystem::path font;

  /** True when the last frame has to be read back. */
  bool wants_capture() const { return screenshot.has_value() || !probes.empty(); }
};

/** Parses --frames N, --screenshot PATH, --probe x,y[;x,y...] and --font PATH. */
std::expected<Options, std::string> parse_options(std::span<const char* const> args);

}  // namespace scx::hello
