#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/script_machine.h"
#include "scx/scx.h"

namespace scx::detail {

/** The device side limit: D3D and Metal both allow 2D textures up to 16384 pixels. */
inline constexpr std::uint32_t kMaxDeviceSide = 16384;
inline constexpr float kMaxScale = 8;

/** The largest --at: a year, so the clock arithmetic cannot overflow. */
inline constexpr std::int64_t kMaxAtMs = 86400000LL * 365;

/** The smallest --atlas-side. */
inline constexpr std::uint32_t kMinAtlasSide = 64;

/** The smallest --op-words: the largest single op and its strings must still fit. */
inline constexpr std::uint32_t kMinOpWords = 64;

/** The 5,000-node E2E (D-57, P2): 300 frames of warm-up, then 2,000 that are measured. */
inline constexpr std::uint32_t kDefaultBenchFrames = 2000;
inline constexpr std::uint32_t kDefaultWarmup = 300;

using script::Point;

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
  /** --op-words N: the op buffer's size in words; 0 is the engine's default. Small forces chunks.
   */
  std::uint32_t op_words = 0;
  /** --bench: forced frames, perf.json at the end (engine/scx/README.md). */
  bool bench = false;
  std::uint32_t bench_frames = kDefaultBenchFrames;
  std::uint32_t warmup = kDefaultWarmup;
  /** --bench-touch N, --bench-move N: change N drawing nodes before each bench frame; --bench-cold:
   * treat each as a first frame. At most one (engine/scx/README.md). */
  std::uint32_t bench_touch = 0;
  std::uint32_t bench_move = 0;
  bool bench_cold = false;
  std::optional<std::filesystem::path> perf_out;
  /** --bench-clock warm|quiet: whether a helper thread keeps another core busy during the bench
   * (D-59). Warm is the default. */
  bool bench_clock_warm = true;
  bool bench_clock_given = false;
  std::uint32_t exit_after_ms = 0;
  /** JS apps (engine/scx/README.md): the script, and the host-driven update (`update_function`). */
  std::optional<std::filesystem::path> bundle;
  /** --after-snap, --after-tree: call the update after the first outputs and write these. */
  std::optional<std::filesystem::path> after_snap;
  std::optional<std::filesystem::path> after_tree;
  /** --services FILE: the answers of the app's services in a headless run. */
  std::optional<std::filesystem::path> services;
  /** --bench-updates N: headless, call the update N times, one per frame, and print the timings. */
  std::uint32_t bench_updates = 0;
  /** --update-after-ms, --update-after-frames: windowed, call the update once. Zero: never. */
  std::uint32_t update_after_ms = 0;
  std::uint32_t update_after_frames = 0;
  /** --cull on|off: skip nodes outside the window in paint (D-46). */
  bool cull = true;
  /** --atlas-side N: the glyph atlas side in pixels; a small one makes it fill and reset (D-46). */
  std::optional<std::uint32_t> atlas_side;
  /** --bold-font FILE: a second face loaded as weight 600 beside the app's fonts. */
  std::optional<std::filesystem::path> bold_font;
  /** --drive: headless; reads one step per line on stdin and prints one JSON line per step
   * (engine/scx/README.md). */
  bool drive = false;
  /** --dev: the developer's run: the JS watchdog is on (D-61). */
  bool dev = false;
  /** --dev-parent PID: the process (the CLI) whose end ends a --dev window (D-61). */
  std::optional<std::uint64_t> dev_parent;
  /** --dev-snaps DIR: a --dev window writes first.png and reload-N.png, the frame each reload first
   * presented, into DIR (the E2E tests' evidence). */
  std::optional<std::filesystem::path> dev_snaps;
  bool log_frames = false;
  bool show_early = false;
  bool list_scenes = false;
  /** The names of the windowed-only flags that were given, for the conflict check. */
  std::vector<std::string_view> windowed_only;

  /** --snap, --tree, --hit or --script: run without a window. */
  bool headless() const {
    return snap.has_value() || tree.has_value() || hit.has_value() || script.has_value() ||
           after_snap.has_value() || after_tree.has_value() || bench_updates != 0 || drive;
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
