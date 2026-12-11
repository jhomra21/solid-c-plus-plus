#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <optional>
#include <span>
#include <string>

#include "scx/tree/op_buffer.h"

namespace scx::hello_tree {

struct Options {
  /** Offscreen: write a PNG of the scene at device size. */
  std::optional<std::filesystem::path> snap;
  /** Offscreen: write the tree as JSON, laid out at the same size. */
  std::optional<std::filesystem::path> tree;
  float width = 640;
  float height = 400;
  float scale = 1;
  std::filesystem::path font;
  /** Windowed only: exit after this many frames. Zero runs until the window is closed. */
  std::uint32_t frames = 0;
  /**
   * The op buffer size in words. A small one makes the writer flush chunks while it builds the
   * scene, which must change nothing about the result.
   */
  std::size_t op_words = tree::kDefaultOpWords;

  bool headless() const { return snap.has_value() || tree.has_value(); }
};

/** Parses --snap PATH, --tree PATH, --size WxH, --scale S, --font PATH and --frames N and
 * --op-words N. */
std::expected<Options, std::string> parse_options(std::span<const char* const> args);

}  // namespace scx::hello_tree
