#include "trace.h"

#include <format>

namespace scx::detail {

std::string damage_json(const tree::PixelRect& rect) {
  if (rect.empty()) return "null";

  return std::format("[{},{},{},{}]", rect.x, rect.y, rect.width, rect.height);
}

std::expected<std::unique_ptr<TraceWriter>, std::string> TraceWriter::open(
    const std::filesystem::path& path) {
  std::unique_ptr<TraceWriter> writer(new TraceWriter());

  writer->out_.open(path, std::ios::binary);

  if (!writer->out_) return std::unexpected("cannot write " + path.string());

  return writer;
}

void TraceWriter::line(std::string_view json) {
  out_ << json << '\n';
  out_.flush();
}

}  // namespace scx::detail
