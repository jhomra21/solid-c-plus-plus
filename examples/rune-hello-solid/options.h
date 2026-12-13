#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>

namespace scx::rune_hello_solid {

/** A logical size in points. */
struct LogicalSize {
  float width = 0;
  float height = 0;
};

/**
 * Rune's hello opens a 420x400 window although its AppSpec says 320x200: winit clamps the inner
 * size up to Rune's default minimum, DEFAULT_MIN_SIZE = (420, 400) (crates/rune/src/window/spec/
 * options.rs:8 and :150, applied with with_min_inner_size at :179). Rune's --snap renders at the
 * AppSpec size. These are the same two sizes here.
 */
inline constexpr LogicalSize kWindowSize{.width = 420, .height = 400};
inline constexpr LogicalSize kSnapSize{.width = 320, .height = 200};

struct Options {
  bool on = false;
  /** Offscreen: write a PNG of the scene at device size. */
  std::optional<std::filesystem::path> snap;
  /** Offscreen: write the tree as JSON, laid out at the same size. */
  std::optional<std::filesystem::path> tree;
  std::optional<LogicalSize> size;
  float scale = 1;
  std::filesystem::path font_dir;
  std::string title = "scx rune-hello-solid";
  /** Windowed only: exit after this many frames. Zero runs until the window is closed. */
  std::uint32_t frames = 0;
  /** Windowed only, for tests: close the window after this many milliseconds. Zero never. */
  std::uint32_t exit_after_ms = 0;
  /** Windowed only, for tests: flip the scene with tree ops after this many milliseconds. */
  std::uint32_t toggle_after_ms = 0;
  /** Windowed only: print one JSON line to stdout for every frame drawn. */
  bool log_frames = false;
  /** Windowed only, for tests: write the first frame as presented to this PNG, then exit. */
  std::optional<std::filesystem::path> window_snap;
  /** Windowed only: show the window at creation (before its first frame) instead of after it. */
  bool show_early = false;
  /** The JS bundle. The default is the one built next to the executable. */
  std::filesystem::path bundle;
  /** Offscreen: call scxApp.toggle() after the first frame, then write the second frame here. */
  std::optional<std::filesystem::path> after_snap;
  std::optional<std::filesystem::path> after_tree;

  /** Offscreen benchmark: call scxApp.toggle() this many times, one per frame, and print each
   * frame's JS time. */
  std::uint32_t bench_updates = 0;

  bool headless() const { return snap || tree || after_snap || after_tree || bench_updates != 0; }
  bool wants_toggle() const { return after_snap || after_tree; }
  /** The logical size: --size, else the snap size offscreen and the window size otherwise. */
  LogicalSize logical_size() const { return size.value_or(headless() ? kSnapSize : kWindowSize); }
};

/**
 * Parses --scene off|on, --snap PATH, --tree PATH, --size WxH, --scale S, --font-dir DIR,
 * --title TEXT, --frames N, --exit-after-ms N, --toggle-after-ms N and --log-frames
 * --window-snap PATH, --show early|late, --bundle PATH, --after-snap PATH, --after-tree PATH and
 * --bench-updates N.
 */
std::expected<Options, std::string> parse_options(std::span<const char* const> args);

}  // namespace scx::rune_hello_solid
