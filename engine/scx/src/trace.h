#pragma once

#include <expected>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <string_view>

#include "scx/tree/damage.h"

namespace scx::detail {

/** A damage rect as a trace field: [x,y,width,height] in device pixels, or null when empty. */
std::string damage_json(const tree::PixelRect& rect);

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
