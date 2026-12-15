#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>

namespace scx::stress_daw {

/** The window's size in points: the plan's 1440x900. */
inline constexpr float kWindowWidth = 1440;
inline constexpr float kWindowHeight = 900;

struct Options {
  /** True: the meters are bound to live slots that C++ writes. False: Solid signals set them. */
  bool live = false;
  /** Draw offscreen with no window. */
  bool headless = false;
  /** Every list row has a text label. */
  bool labels = true;
  /** Skip nodes outside the window in paint (D-46). --no-cull draws every node, for comparison. */
  bool cull = true;
  /** Glyph atlas side in pixels. A small one makes the atlas fill and reset (D-46 failure 17). */
  std::uint32_t atlas_side = 512;
  /** Byte budget of the shaped-line cache; 0 keeps the engine's default. A small one makes it
   * evict (D-46 failure 22). */
  std::uint32_t text_cache_bytes = 0;
  /** Headless: from this frame on, draw at `rescale_to` instead of `scale` (D-46 failure 16). */
  std::optional<std::uint32_t> rescale_after;
  float rescale_to = 2;
  std::uint32_t seed = 1;
  /** Multiplies how far the playhead and the scrolls move each frame. */
  double speed = 1;
  float scale = 1;

  /** Headless: write the frame number --at-frame as a PNG, and the tree as JSON. */
  std::optional<std::filesystem::path> snap;
  std::optional<std::filesystem::path> tree;
  std::uint32_t at_frame = 0;

  /** Measure frames and write perf.json. */
  bool bench = false;
  std::uint32_t bench_frames = 2000;
  std::uint32_t warmup_frames = 300;
  /** Block the main thread in JS once, after the measured frames, and time the gap. */
  bool stall_test = false;
  std::uint32_t stall_ms = 1000;
  /** Time the 10,000-op batch, 50 times. On with --bench. */
  bool batch_bench = true;
  /** --bench-clock warm|quiet: a helper thread keeps another core busy during --bench (D-59). */
  bool warm_clock = true;
  bool bench_clock_given = false;
  std::filesystem::path perf_out = "perf.json";

  /** Windowed: keep asking for frames (the scene animates). --static draws only when needed. */
  bool animate = true;
  /** Windowed, without --bench: exit after this many frames. Zero runs until the window closes. */
  std::uint32_t frames = 0;

  std::filesystem::path bundle;
  std::filesystem::path font_dir;

  /** True when the run measures something: frames are timed and perf.json is written. */
  bool measures() const { return bench || stall_test; }

  /** True when the helper thread runs: only a --bench run, and not with --bench-clock quiet. */
  bool warm() const { return bench && warm_clock; }
};

/**
 * --meters signals|live, --headless, --no-labels, --no-cull, --seed N, --speed X, --scale S,
 * --atlas-side N, --text-cache-bytes N, --rescale-after N, --rescale-to S,
 * --snap PNG, --tree JSON, --at-frame N,
 * --bench, --bench-clock warm|quiet, --bench-frames N, --warmup N, --stall-test, --stall-ms N,
 * --no-batch-bench,
 * --perf-out PATH, --static, --frames N, --bundle PATH, --font-dir DIR.
 */
std::expected<Options, std::string> parse_options(std::span<const char* const> args);

}  // namespace scx::stress_daw
