#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>

#include "scx/tree/op_buffer.h"

namespace scx::hello_solid {

struct Options {
  /** Offscreen: write a PNG of the first frame at device size. */
  std::optional<std::filesystem::path> snap;
  /** Offscreen: write the tree of the first frame as JSON, laid out at the same size. */
  std::optional<std::filesystem::path> tree;
  /** Offscreen: call scxApp.update() after the first frame, then write the second frame here. */
  std::optional<std::filesystem::path> after_snap;
  std::optional<std::filesystem::path> after_tree;
  float width = 640;
  float height = 400;
  float scale = 1;
  std::filesystem::path font;
  /** A second face, loaded as weight 600 beside `font` (weight 400). Empty: one face for all. */
  std::filesystem::path bold_font;
  /** The JS bundle. The default is the one built next to the executable. */
  std::filesystem::path bundle;
  /** Windowed only: exit after this many frames. Zero runs until the window is closed. */
  std::uint32_t frames = 0;
  /** Windowed only: call scxApp.update() once this many frames have been drawn. Zero never. */
  std::uint32_t update_after_frames = 0;
  /** Side of the glyph atlas in pixels. A small one makes it fill and reset (D-46). */
  std::uint32_t atlas_side = 1024;
  /** Skip nodes outside the window in paint (D-46). `--cull off` draws every node. */
  bool cull = true;
  /** The op buffer size in words; a small one forces the JS writer to flush chunks. */
  std::size_t op_words = tree::kDefaultOpWords;

  /** Offscreen benchmark: call scxApp.update() this many times, one per frame, and print each
   * frame's JS time. */
  std::uint32_t bench_updates = 0;

  bool headless() const { return snap || tree || after_snap || after_tree || bench_updates != 0; }
  bool wants_update() const { return after_snap || after_tree; }
};

/**
 * Parses --snap PATH, --tree PATH, --after-snap PATH, --after-tree PATH, --size WxH, --scale S,
 * --font PATH, --bundle PATH, --frames N, --update-after-frames N, --op-words N, --bench-updates
 * N, --cull on|off, --atlas-side N and --bold-font PATH.
 */
std::expected<Options, std::string> parse_options(std::span<const char* const> args);

}  // namespace scx::hello_solid
