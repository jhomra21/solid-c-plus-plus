#pragma once

#include <expected>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <string_view>

namespace scx::detail {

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
