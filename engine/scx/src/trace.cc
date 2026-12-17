#include "trace.h"

#include <format>

#include "scx/tree/dump.h"
#include "scx/tree/schema_info.h"

namespace scx::detail {

std::string batch_ops(const tree::ApplyStats& stats) {
  std::string out;

  for (const tree::OpInfo& info : tree::kOpInfos) {
    const std::uint32_t count = stats.by_opcode.at(static_cast<std::size_t>(info.opcode));

    if (count == 0) continue;
    out += std::format("{}{}:{}", out.empty() ? "" : ",", tree::json_string(info.name), count);
  }

  return out;
}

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
