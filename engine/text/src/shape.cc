#include "shape.h"

#include <graphemebreak.h>
#include <linebreak.h>

#include <algorithm>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/text/limits.h"
#include "unicode.h"

namespace scx::text {

namespace {

/** libunibreak's language: none, so no rule depends on the machine or on a guess. */
constexpr const char* kNoLanguage = "";

const utf8_t* bytes_of(std::string_view text) {
  // SAFETY: libunibreak takes UTF-8 as unsigned bytes; char may be read through unsigned char.
  return reinterpret_cast<const utf8_t*>(text.data());
}

/** The reach of a glyph whose ink is in `box` around its pen. */
InkReach reach_in(const hb_glyph_extents_t& box, const ParagraphGlyph& glyph) {
  if (box.width == 0 || box.height == 0) return {};
  const std::int32_t left = glyph.x_offset + box.x_bearing;
  const std::int32_t top = glyph.y_offset + box.y_bearing;

  return {
      .left = std::max(0, -left),
      .right = std::max(0, left + box.width - glyph.advance),
      .up = std::max(0, top),
      .down = std::max(0, -(top + box.height)),
  };
}

/** Where the ink of a glyph is, with no width when the face does not say. */
hb_glyph_extents_t ink_of(hb_font_t* font, std::uint32_t glyph) {
  hb_glyph_extents_t box{};

  return hb_font_get_glyph_extents(font, glyph, &box) != 0 ? box : hb_glyph_extents_t{};
}

/** The same from the glyphs the face was asked for before: HarfBuzz reads the outline each time. */
const hb_glyph_extents_t& known_ink_of(Face& face, std::int32_t size_units, std::uint32_t glyph) {
  if (face.inks.empty()) face.inks.resize(kKnownInks);
  GlyphInk& known = nth(face.inks, glyph % kKnownInks);

  if (known.glyph != glyph || known.size_units != size_units) {
    known = {
        .glyph = glyph,
        .size_units = size_units,
        .box = ink_of(face.hb_font.get(), glyph),
    };
  }

  return known.box;
}

/** Marks the clusters that are one hanging space. */
void find_hanging(std::string_view text, std::vector<std::uint8_t>& flags) {
  for (std::size_t at = 0; at < text.size();) {
    const CodePoint point = decode(text, at);
    const std::size_t next = at + point.length;
    const bool whole = next >= text.size() || (nth(flags, next) & kClusterStart) != 0;

    if (whole && (nth(flags, at) & kClusterStart) != 0 && is_hanging_space(point.value)) {
      nth(flags, at) |= kHangs;
    }

    at = next;
  }
}

void widen(InkReach& ink, const InkReach& by) {
  ink.left = std::max(ink.left, by.left);
  ink.right = std::max(ink.right, by.right);
  ink.up = std::max(ink.up, by.up);
  ink.down = std::max(ink.down, by.down);
}

class Shaper {
 public:
  Shaper(std::string_view text, const TextStyle& style, const FaceChain& chain, hb_buffer_t* buffer)
      : text_(text), size_units_(style.size_units), chain_(chain), buffer_(buffer) {}

  void shape(const Item& item, ShapedParagraph& out) {
    Face& face = *nth(chain_.faces, item.face);
    hb_font_t* const font = font_at(face, size_units_);
    const bool rtl = (item.level & 1U) != 0;

    // Clearing also resets direction, script and language, so they are set again every time.
    hb_buffer_clear_contents(buffer_);
    // The whole paragraph is the context, so a letter joins across the edges of its run.
    hb_buffer_add_utf8(buffer_, text_.data(), static_cast<int>(text_.size()), item.start,
                       static_cast<int>(item.end - item.start));
    hb_buffer_set_direction(buffer_, rtl ? HB_DIRECTION_RTL : HB_DIRECTION_LTR);
    hb_buffer_set_script(buffer_, item.script);
    hb_buffer_set_language(buffer_,
                           item.script == HB_SCRIPT_LATIN ? english_ : HB_LANGUAGE_INVALID);
    hb_shape(font, buffer_, nullptr, 0);

    ShapedRun run{
        .start = item.start,
        .end = item.end,
        .first_glyph = static_cast<std::uint32_t>(out.glyphs.size()),
        .face = item.face,
        .rtl = rtl,
    };

    take_glyphs(face, run, out.glyphs);
    out.runs.push_back(run);
  }

 private:
  void take_glyphs(Face& face, ShapedRun& run, std::vector<ParagraphGlyph>& glyphs) {
    unsigned int count = 0;
    const hb_glyph_info_t* infos = hb_buffer_get_glyph_infos(buffer_, &count);
    const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer_, &count);

    const std::int32_t lost = planted::active(planted::kWasmAdvanceRoundsDown) ? 1 : 0;

    for (unsigned int index = 0; index < count; ++index) {
      const ParagraphGlyph glyph{
          .id = infos[index].codepoint,
          .cluster = infos[index].cluster,
          .advance = positions[index].x_advance - (positions[index].x_advance % 2 * lost),
          .x_offset = positions[index].x_offset,
          .y_offset = positions[index].y_offset,
      };

      widen(run.ink, reach_in(known_ink_of(face, size_units_, glyph.id), glyph));
      glyphs.push_back(glyph);
    }

    run.glyph_count = count;
  }

  std::string_view text_;
  std::int32_t size_units_;
  FaceChain chain_;
  hb_buffer_t* buffer_;
  hb_language_t english_ = hb_language_from_string("en", -1);
};

}  // namespace

hb_font_t* font_at(Face& face, std::int32_t size_units) {
  const auto units = static_cast<std::uint32_t>(size_units);

  // The FreeType face keeps its old size, so the next raster has to set both again.
  if (face.sized_units != units || units == 0) {
    hb_font_set_scale(face.hb_font.get(), size_units, size_units);
    face.sized_units = 0;
  }

  return face.hb_font.get();
}

InkReach glyph_reach(hb_font_t* font, const ParagraphGlyph& glyph) {
  return reach_in(ink_of(font, glyph.id), glyph);
}

std::size_t ShapedParagraph::bytes() const {
  return (glyphs.capacity() * sizeof(ParagraphGlyph)) + (runs.capacity() * sizeof(ShapedRun)) +
         flags.capacity() + bidi.bytes();
}

void find_clusters(std::string_view paragraph, std::vector<char>& scratch,
                   std::vector<std::uint8_t>& flags) {
  const std::size_t size = paragraph.size();

  if (is_plain(paragraph)) {
    flags.assign(size, kClusterStart);
    find_hanging(paragraph, flags);

    return;
  }

  flags.assign(size, 0);
  nth(flags, 0) = kClusterStart;
  scratch.resize(size);
  set_graphemebreaks_utf8(bytes_of(paragraph), size, kNoLanguage, scratch.data());

  for (std::size_t at = 1; at < size; ++at) {
    if (nth(scratch, at - 1) == GRAPHEMEBREAK_BREAK) nth(flags, at) = kClusterStart;
  }

  find_hanging(paragraph, flags);
}

void find_line_breaks(std::string_view paragraph, std::vector<char>& scratch,
                      std::vector<std::uint8_t>& flags) {
  const std::size_t size = paragraph.size();

  if (size == 0) return;
  scratch.resize(size);
  set_linebreaks_utf8(bytes_of(paragraph), size, kNoLanguage, scratch.data());

  for (std::size_t at = 1; at < size; ++at) {
    const char kind = nth(scratch, at - 1);
    const bool open = kind == LINEBREAK_ALLOWBREAK || kind == LINEBREAK_MUSTBREAK;

    if (open && nth(flags, at) != 0) nth(flags, at) |= kBreakBefore;
  }
}

void shape_paragraph(std::string_view paragraph, const TextStyle& style, const FaceChain& chain,
                     ShapeScratch& scratch, ShapedParagraph& made) {
  made.glyphs.clear();
  made.runs.clear();
  made.bidi = Bidi::resolve(paragraph, style.direction, scratch.bidi_text);
  find_clusters(paragraph, scratch.breaks, made.flags);
  // A paragraph that is shaped in pieces is cut where a line may start.
  made.has_line_breaks = paragraph.size() > kMaxShapeBytes;

  if (made.has_line_breaks) find_line_breaks(paragraph, scratch.breaks, made.flags);
  itemize(paragraph, made, chain, scratch.items);
  made.glyphs.reserve(paragraph.size());
  made.runs.reserve(scratch.items.size());
  Shaper shaper(paragraph, style, chain, scratch.buffer.get());

  for (const Item& item : scratch.items) shaper.shape(item, made);

  // The reserve above is one glyph a byte, which other scripts do not need.
  if (made.glyphs.capacity() > 2 * made.glyphs.size()) made.glyphs.shrink_to_fit();
}

}  // namespace scx::text