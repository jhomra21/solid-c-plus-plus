#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/scx.h"

namespace scx::detail {

/** The device side limit: D3D and Metal both allow 2D textures up to 16384 pixels. */
inline constexpr std::uint32_t kMaxDeviceSide = 16384;
inline constexpr float kMaxScale = 8;

/** The largest --at: a year, so the clock arithmetic cannot overflow. */
inline constexpr std::int64_t kMaxAtMs = 86400000LL * 365;

/** A point in window logical points. */
struct Point {
  float x = 0;
  float y = 0;
};

/** The parsed command line. A field that was not given stays empty. */
struct Flags {
  std::optional<std::filesystem::path> snap;
  std::optional<std::filesystem::path> tree;
  std::optional<std::filesystem::path> window_snap;
  std::optional<std::filesystem::path> font_dir;
  std::optional<std::filesystem::path> script;
  std::optional<std::filesystem::path> trace;
  /** --at MS: the virtual clock's time before the script and the outputs. */
  std::optional<Millis> at;
  std::optional<std::string> scene;
  std::optional<std::string> title;
  std::optional<LogicalSize> size;
  std::optional<float> scale;
  /** --hit x,y: the point (window logical points) to hit-test. */
  std::optional<Point> hit;
  std::uint32_t frames = 0;
  std::uint32_t exit_after_ms = 0;
  bool log_frames = false;
  bool show_early = false;
  bool list_scenes = false;
  /** The names of the windowed-only flags that were given, for the conflict check. */
  std::vector<std::string_view> windowed_only;

  /** --snap, --tree, --hit or --script: run without a window. */
  bool headless() const {
    return snap.has_value() || tree.has_value() || hit.has_value() || script.has_value();
  }
};

/** Parses the arguments after the program name. The error is one line, with no program name. */
std::expected<Flags, std::string> parse_flags(std::span<const char* const> args);

/**
 * Checks what only the whole command line and the app can say: the scene exists, windowed-only
 * flags are not mixed with headless ones, and the size times the scale fits a texture. `size` is
 * the size the run will use.
 */
std::expected<void, std::string> validate_flags(const Flags& flags, const AppConfig& config,
                                                LogicalSize size);

/** Opens the file for append, creating its folder, and removes it again if it did not exist. */
std::expected<void, std::string> probe_writable(const std::filesystem::path& path);

/** The text on one line: a line break becomes a space. */
std::string one_line(std::string text);

}  // namespace scx::detail
