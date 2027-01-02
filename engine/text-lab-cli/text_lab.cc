#include <cmath>
#include <span>

#include "operations.h"
#include "print.h"
#include "scx/core/alloc_counter.h"
#include "scx/core/nth.h"
#include "scx/text/segment.h"

namespace scx::text_lab {

namespace {

constexpr float kUnitsPerPixel = 64;

const char* flag(bool value) { return value ? "true" : "false"; }

std::string rect(const Rect& box) {
  return digits(box.x) + "," + digits(box.y) + "," + digits(box.width) + "," + digits(box.height);
}

std::string quad_text(const text::GlyphQuad& quad) {
  return "[" + rect(quad.rect) + "," + rect(quad.uv) + "]";
}

std::string quads(std::span<const text::GlyphQuad> glyphs) { return list_of(glyphs, quad_text); }

std::string quads(std::span<const text::PlacedGlyph> glyphs, float texel) {
  return list_of(glyphs,
                 [&](const text::PlacedGlyph& glyph) { return quad_text(glyph.quad(texel)); });
}

/** One pixel of the glyph atlas in texture coordinates. */
float texel_of(const text::FontEngine& fonts) {
  return 1.0F / static_cast<float>(fonts.atlas().size.width);
}

std::string size_of(const PixelSize& size) {
  return "[" + digits(size.width) + "," + digits(size.height) + "]";
}

std::string line_of(const text::Layout& layout, const text::Line& line, Detail detail,
                    float texel) {
  std::string out = R"({"start":)" + digits(line.start) + R"(,"end":)" + digits(line.end) +
                    R"(,"x":)" + digits(line.x) + R"(,"top":)" + digits(line.top) +
                    R"(,"baseline":)" + digits(line.baseline) + R"(,"width":)" +
                    digits(line.width) + R"(,"runs":)" + digits(line.run_count) + R"(,"rtl":)" +
                    flag(line.rtl) + R"(,"truncated":)" + flag(line.truncated);

  if (detail == Detail::kGlyphs) out += R"(,"glyphs":)" + quads(layout.glyphs(line), texel);

  return out + "}";
}

/** A layout without the braces around it, so a caller can add to it. `texel` is as in `quad`. */
std::string body_of(const text::Layout& layout, Detail detail, float texel) {
  const PixelRect ink = layout.ink_bounds();

  std::string out = R"("size":)" + size_of(layout.size()) + R"(,"ink":[)" + digits(ink.x) + "," +
                    digits(ink.y) + "," + digits(ink.width) + "," + digits(ink.height) +
                    R"(],"truncated":)" + flag(layout.truncated()) + R"(,"lineCount":)" +
                    digits(layout.lines().size());

  if (detail == Detail::kSize) return out;

  return out + R"(,"lines":)" + list_of(layout.lines(), [&](const text::Line& line) {
           return line_of(layout, line, detail, texel);
         });
}

std::string error_line(const std::string& message) { return R"({"error":")" + message + R"("})"; }

std::string pixel_rect(const PixelRect& box) {
  return digits(box.x) + "," + digits(box.y) + "," + digits(box.width) + "," + digits(box.height);
}

std::string caret_of(const text::Caret& caret) {
  return digits(caret.offset) + (caret.affinity == text::Affinity::kUpstream ? ",0" : ",1");
}

std::string stops_of(const text::Layout& layout) {
  return list_of(layout.lines(), [&](const text::Line& line) {
    return list_of(layout.stops(line), [](const text::CaretStop& stop) {
      return "[" + caret_of({.offset = stop.offset, .affinity = stop.affinity}) + "," +
             digits(stop.x) + "]";
    });
  });
}

/** The line and the rectangle of a caret at every offset, two past the end too. */
std::string offsets_of(const text::Layout& layout, std::uint32_t size, text::Affinity affinity) {
  std::string out = "[";

  for (std::uint32_t offset = 0; offset <= size + 2; ++offset) {
    const text::Caret caret{.offset = offset, .affinity = affinity};

    if (offset > 0) out += ',';
    out += "[" + digits(layout.line_of(caret)) + "," + pixel_rect(layout.caret_rect(caret)) + "]";
  }

  return out + "]";
}

/** Every boundary of a text, each found from the one before it, forward and back. */
std::string segments(std::string_view text) {
  using Step = std::size_t (*)(std::string_view, std::size_t);

  const auto forward = [&](Step step) {
    std::vector<std::size_t> found;

    for (std::size_t at = 0; at < text.size(); found.push_back(at)) at = step(text, at);

    return list_of(found, digits<std::size_t>);
  };

  const auto back = [&](Step step) {
    std::vector<std::size_t> found;

    for (std::size_t at = text.size(); at > 0; found.push_back(at)) at = step(text, at);

    return list_of(found, digits<std::size_t>);
  };

  std::vector<std::size_t> offsets(text.size() + 2);
  std::size_t next = 0;

  for (std::size_t& offset : offsets) offset = next++;

  return R"({"nextGrapheme":)" + forward(text::next_grapheme) + R"(,"prevGrapheme":)" +
         back(text::prev_grapheme) + R"(,"nextWord":)" + forward(text::next_word) +
         R"(,"prevWord":)" + back(text::prev_word) + R"(,"boundary":)" +
         list_of(offsets,
                 [&](std::size_t at) { return flag(text::is_grapheme_boundary(text, at)); }) +
         R"(,"wordAfter":)" +
         list_of(offsets, [&](std::size_t at) { return digits(text::next_word(text, at)); }) +
         R"(,"wordBefore":)" +
         list_of(offsets, [&](std::size_t at) { return digits(text::prev_word(text, at)); }) +
         R"(,"toUtf16":)" +
         list_of(offsets, [&](std::size_t at) { return digits(text::byte_to_utf16(text, at)); }) +
         R"(,"fromUtf16":)" +
         list_of(offsets, [&](std::size_t at) { return digits(text::utf16_to_byte(text, at)); }) +
         R"(,"utf16Length":)" + digits(text::utf16_length(text)) + "}";
}

/** The steps by word and cluster from one end of a text to the other, and what they allocated. */
std::string steps(std::string_view text) {
  const std::uint64_t before = allocation_count();
  std::size_t words = 0;
  std::size_t clusters = 0;

  for (std::size_t at = 0; at < text.size(); ++words) at = text::next_word(text, at);

  for (std::size_t at = text.size(); at > 0; ++words) at = text::prev_word(text, at);
  const std::uint64_t between = allocation_count();

  for (std::size_t at = 0; at < text.size(); ++clusters) at = text::next_grapheme(text, at);

  for (std::size_t at = text.size(); at > 0; ++clusters) at = text::prev_grapheme(text, at);

  return R"({"words":)" + digits(words) + R"(,"clusters":)" + digits(clusters) +
         R"(,"allocations":[)" + digits(between - before) + "," +
         digits(allocation_count() - between) + "]}";
}

float pixels(const Operation& operation) {
  return static_cast<float>(operation.style.size_units) / kUnitsPerPixel;
}

std::uint32_t weight(const Operation& operation) {
  return static_cast<std::uint32_t>(operation.style.weight);
}

}  // namespace

std::string Lab::run(const Operation& operation) {
  if (operation.op == "layout") return layout(operation);

  if (operation.op == "measure") return measure(operation);

  if (operation.op == "carets") return carets(operation);

  if (operation.op == "shape") return shape(operation);

  if (operation.op == "again") return again(operation);

  if (operation.op == "paint") return paint(operation);

  if (operation.op == "segment") return segments(operation.text);

  if (operation.op == "inside") return inside(operation);

  if (operation.op == "steps") return steps(operation.text);

  return control(operation);
}

std::string Lab::layout(const Operation& operation) {
  Kept unnamed;
  Kept& kept = operation.name.empty() ? unnamed : kept_[operation.name];
  const std::uint64_t before = allocation_count();

  kept.layout = fonts_->layout(operation.text, operation.style, operation.spec, &kept.ref);
  const std::uint64_t laid_out = allocation_count();

  if (operation.detail == Detail::kGlyphs) {
    for (const text::Line& line : kept.layout->lines()) kept.layout->glyphs(line);
  }

  const std::uint64_t painted = allocation_count();

  return "{" + body_of(*kept.layout, operation.detail, texel_of(*fonts_)) + R"(,"allocations":[)" +
         digits(laid_out - before) + "," + digits(painted - laid_out) + "]}";
}

/** Everything `Layout` says about carets. `detail` below `glyphs` leaves the offsets out. */
std::string Lab::carets(const Operation& operation) {
  const text::Layout& layout =
      *fonts_->layout(operation.text, operation.style, operation.spec, nullptr);

  std::string out = "{" + body_of(layout, Detail::kLines, texel_of(*fonts_)) + R"(,"stops":)" +
                    stops_of(layout) + R"(,"hits":)" +
                    list_of(operation.points, [&](const Pair& point) {
                      return "[" + caret_of(layout.hit(point.first, point.second)) + "]";
                    });

  out += R"(,"selections":)" + list_of(operation.ranges, [&](const Pair& range) {
           std::vector<PixelRect> rects;

           layout.selection_rects(static_cast<std::uint32_t>(range.first),
                                  static_cast<std::uint32_t>(range.second), rects);

           return list_of(rects, [](const PixelRect& box) { return "[" + pixel_rect(box) + "]"; });
         });

  if (operation.detail != Detail::kGlyphs) return out + "}";
  const auto size = static_cast<std::uint32_t>(operation.text.size());

  return out + R"(,"upstream":)" + offsets_of(layout, size, text::Affinity::kUpstream) +
         R"(,"downstream":)" + offsets_of(layout, size, text::Affinity::kDownstream) + "}";
}

std::string Lab::measure(const Operation& operation) {
  const std::uint64_t before = allocation_count();
  const PixelSize size = fonts_->measure(operation.text, operation.style, operation.spec);
  const std::uint64_t after = allocation_count();

  return R"({"size":)" + size_of(size) + R"(,"allocations":[)" + digits(after - before) + "]}";
}

std::string Lab::shape(const Operation& operation) {
  const auto line = fonts_->shape(operation.text, pixels(operation), weight(operation));

  if (!line) return error_line(line.error());

  return R"({"width":)" + digits((*line)->width) + R"(,"ascent":)" + digits((*line)->ascent) +
         R"(,"descent":)" + digits((*line)->descent) + R"(,"glyphs":)" + quads((*line)->glyphs) +
         "}";
}

const text::Layout* Lab::kept_layout(const Operation& operation) const {
  const auto found = kept_.find(operation.name);

  return found == kept_.end() ? nullptr : found->second.layout;
}

void Lab::forget_layouts() {
  for (auto& [name, kept] : kept_) kept.layout = nullptr;
}

/** Prints a layout through the pointer an earlier operation got in the same frame. */
std::string Lab::again(const Operation& operation) {
  const text::Layout* layout = kept_layout(operation);

  if (layout == nullptr) return error_line("nothing is kept under that name");

  return "{" + body_of(*layout, operation.detail, texel_of(*fonts_)) + "}";
}

/** One line's quads, of a layout an earlier operation got in the same frame. */
std::string Lab::paint(const Operation& operation) {
  const text::Layout* layout = kept_layout(operation);

  if (layout == nullptr) return error_line("nothing is kept under that name");
  const auto lines = layout->lines();

  if (operation.value < 0 || operation.value >= static_cast<double>(lines.size())) {
    return error_line("the layout has no such line");
  }

  const text::Line& line = nth(lines, static_cast<std::size_t>(operation.value));

  return R"({"glyphs":)" + quads(layout->glyphs(line), texel_of(*fonts_)) + "}";
}

std::string Lab::stats() const {
  const text::TextCacheStats now = fonts_->cache_stats();

  return R"({"hits":)" + digits(now.hits) + R"(,"misses":)" + digits(now.misses) +
         R"(,"evictions":)" + digits(now.evictions) + R"(,"atlasResets":)" +
         digits(now.atlas_resets) + R"(,"entries":)" + digits(now.entries) + R"(,"bytes":)" +
         digits(now.bytes) + R"(,"budgetBytes":)" + digits(now.budget_bytes) +
         R"(,"atlasResetSinceFrame":)" + flag(fonts_->atlas_reset_since_frame()) + "}";
}

std::string Lab::control(const Operation& operation) {
  if (operation.op == "frame") {
    fonts_->begin_frame(static_cast<float>(operation.value));
    forget_layouts();
  } else if (operation.op == "retry") {
    fonts_->begin_retry();
  } else if (operation.op == "reset") {
    fonts_->reset_text();
    forget_layouts();
  } else if (operation.op == "budget") {
    fonts_->set_cache_budget(static_cast<std::size_t>(operation.value));
  } else if (operation.op != "stats") {
    return error_line("unknown operation");
  }

  return stats();
}

}  // namespace scx::text_lab
