// The one operation that does not go through the public API: what the engine resolved for a
// paragraph before it shaped it. The Unicode conformance data is about these levels and breaks, and
// a layout shows them only together with glyphs and widths.

#include <string>
#include <vector>

#include "bidi.h"
#include "operations.h"
#include "print.h"
#include "shape.h"
#include "unicode.h"

namespace scx::text_lab {

std::string inside(const Operation& operation) {
  const std::string_view paragraph = operation.text;
  std::string bidi_scratch;
  std::vector<char> break_scratch;
  std::vector<std::uint8_t> flags;
  std::vector<text::DirectionRun> runs;

  const text::Bidi bidi = text::Bidi::resolve(paragraph, operation.style.direction, bidi_scratch);

  bidi.visual_runs(0, static_cast<std::uint32_t>(paragraph.size()), runs);
  text::find_clusters(paragraph, break_scratch, flags);
  text::find_line_breaks(paragraph, break_scratch, flags);
  std::vector<std::uint32_t> starts;

  for (std::size_t at = 0; at < paragraph.size(); at += text::decode(paragraph, at).length) {
    starts.push_back(static_cast<std::uint32_t>(at));
  }

  return R"({"base":)" + digits(bidi.rtl() ? 1 : 0) + R"(,"levels":)" +
         list_of(starts,
                 [&](std::uint32_t at) {
                   return digits(static_cast<std::uint32_t>(bidi.level_at(at)));
                 }) +
         R"(,"runs":)" +
         list_of(runs,
                 [](const text::DirectionRun& run) {
                   return "[" + digits(run.start) + "," + digits(run.end) + "," +
                          digits(run.rtl ? 1 : 0) + "]";
                 }) +
         R"(,"flags":)" +
         list_of(flags,
                 [](std::uint8_t flag) { return digits(static_cast<std::uint32_t>(flag)); }) +
         "}";
}

}  // namespace scx::text_lab
