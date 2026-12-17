#pragma once

#include <expected>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <string_view>

#include "scx/tree/damage.h"
#include "scx/tree/decoder.h"

namespace scx::detail {

/** A damage rect as a trace field: [x,y,width,height] in device pixels, or null when empty. */
std::string damage_json(const tree::PixelRect& rect);

/** The ops of one applied batch as the body of a JSON object: `"set_text":1,"commit":1`. */
std::string batch_ops(const tree::ApplyStats& stats);

/**
 * The `--trace` file: one JSON object per line, in the order things happened. Every line is
 * flushed when it is written, so a run that fails still leaves the lines up to the failure.
 */
class TraceWriter {
 public:
  static std::expected<std::unique_ptr<TraceWriter>, std::string> open(
      const std::filesystem::path& path);

  void line(std::string_view json);

 private:
  TraceWriter() = default;

  std::ofstream out_;
};

}  // namespace scx::detail
