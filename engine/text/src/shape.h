#pragma once

#include <hb.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "bidi.h"
#include "face.h"
#include "scx/text/paragraph.h"

namespace scx::text {

/** One glyph as HarfBuzz placed it, in 26.6 units. */
struct ParagraphGlyph {
  std::uint32_t id = 0;
  /** The byte its cluster starts at. */
  std::uint32_t cluster = 0;
  std::int32_t advance = 0;
  std::int32_t x_offset = 0;
  std::int32_t y_offset = 0;
};

static_assert(sizeof(ParagraphGlyph) == 20, "the shape cache holds one of these per glyph");

/** How far the ink of a run's glyphs reaches past the run's own advance and the baseline. */
struct InkReach {
  std::int32_t left = 0;
  std::int32_t right = 0;
  std::int32_t up = 0;
  std::int32_t down = 0;
};

/** The reach of one glyph around its own pen, at the size the font is set to. */
InkReach glyph_reach(hb_font_t* font, const ParagraphGlyph& glyph);

/** Glyphs shaped by one call: one level, script and face. Runs are in the order of the text. */
struct ShapedRun {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  std::uint32_t first_glyph = 0;
  std::uint32_t glyph_count = 0;
  std::uint32_t face = 0;
  bool rtl = false;
  InkReach ink;
};

/** Steps 1 to 5 of plans/phase-3-design.md, 4.1.1: all that does not depend on the width. */
struct ShapedParagraph {
  std::vector<ParagraphGlyph> glyphs;
  std::vector<ShapedRun> runs;
  /** `ByteFlags`, one byte for each byte of text. */
  std::vector<std::uint8_t> flags;
  Bidi bidi;
  /** `flags` has `kBreakBefore` where a line may start. Found when a line is first broken to fit,
   * which most labels never are. */
  bool has_line_breaks = false;

  std::size_t bytes() const;
};

/** A part of a paragraph that one shaping call gets. */
struct Item {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  std::uint32_t face = 0;
  hb_script_t script = HB_SCRIPT_INVALID;
  std::uint8_t level = 0;
};

/** Buffers kept from paragraph to paragraph, so shaping allocates only what the cache keeps. */
struct ShapeScratch {
  std::vector<char> breaks;
  std::vector<Item> items;
  std::string bidi_text;
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> buffer{hb_buffer_create()};
};

/** Cluster starts and hanging spaces (UAX #29). */
void find_clusters(std::string_view paragraph, std::vector<char>& scratch,
                   std::vector<std::uint8_t>& flags);

/** Adds the places where a line may start (UAX #14) to what `find_clusters` found. */
void find_line_breaks(std::string_view paragraph, std::vector<char>& scratch,
                      std::vector<std::uint8_t>& flags);

/** Runs of one level, script and face, none longer than `kMaxShapeBytes`. */
void itemize(std::string_view paragraph, const ShapedParagraph& shaped, const FaceChain& chain,
             std::vector<Item>& out);

/** `made` may hold a paragraph that is not needed any more, whose memory is used again. */
void shape_paragraph(std::string_view paragraph, const TextStyle& style, const FaceChain& chain,
                     ShapeScratch& scratch, ShapedParagraph& made);

}  // namespace scx::text