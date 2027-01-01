#pragma once

#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

#include "face.h"
#include "layout_cache.h"
#include "line_break.h"
#include "scx/text/paragraph.h"
#include "shape.h"

namespace scx::text {

enum class Placement : std::uint8_t {
  kPlaced,
  /** The glyph has no ink, or can never be in the atlas. */
  kNothing,
  /** The atlas has no room left. */
  kFull,
};

/** What the layouter needs of the font engine: the faces, the atlas and the shared byte budget. */
class GlyphSource {
 public:
  GlyphSource() = default;
  GlyphSource(const GlyphSource&) = delete;
  GlyphSource& operator=(const GlyphSource&) = delete;
  GlyphSource(GlyphSource&&) = delete;
  GlyphSource& operator=(GlyphSource&&) = delete;
  virtual ~GlyphSource() = default;

  virtual FaceChain chain_for(float weight) const = 0;
  /** Moves on when a face joins the chain. */
  virtual std::uint32_t fonts_epoch() const = 0;
  /** Moves on when the atlas is emptied. */
  virtual std::uint32_t atlas_epoch() const = 0;
  /** Fills `quad` for a pen at the origin. */
  virtual Placement place(std::uint32_t face, std::uint32_t glyph, std::int32_t size_units,
                          GlyphQuad& quad) = 0;
  /** Empties a full atlas, when this frame still may. */
  virtual void make_room() = 0;
  /** The bytes the layouts may take now. */
  virtual std::size_t layout_room() const = 0;
  /** The bytes they take after a change, so the other user of the budget keeps to the rest. */
  virtual void layouts_take(std::size_t bytes) = 0;
};

/** Lays out texts and keeps the results: the steps of plans/phase-3-design.md, 4.1.1. */
class Layouter {
 public:
  explicit Layouter(GlyphSource& source) : source_(&source) {}

  /** `text` is valid UTF-8. Every text has a layout, so this never fails. */
  const Layout* layout(std::string_view text, const TextStyle& style, const LineSpec& spec,
                       LayoutRef* ref);

  std::span<const GlyphQuad> glyphs(const LayoutEntry& entry, const Line& line);

  void begin_frame();
  void clear();
  /** Drops what no longer fits after the budget changed. */
  void trim();
  /** Drops what no longer fits after the other user of the budget grew, and does not touch it. */
  void make_way() { cache_.trim(source_->layout_room()); }

  const LayoutCache& cache() const { return cache_; }
  /** Layouts found in the cache, and paragraphs shaped. */
  std::uint64_t hits() const { return hits_; }
  std::uint64_t shaped() const { return shaped_; }

 private:
  const LayoutEntry& find_or_make(const StyledText& key, const LineSpec& spec, bool cut,
                                  const LayoutRef* ref);
  LayoutEntry& make(const StyledText& key, const LineSpec& spec, bool cut, std::size_t hash);
  void add_paragraphs(LayoutEntry& entry, std::string_view text);
  const ParagraphLines& lines_of(const StyledText& key, const ParagraphSpec& spec,
                                 LayoutPart& part);
  const ParagraphLines& break_lines(const StyledText& key, const ParagraphSpec& spec,
                                    std::size_t hash, LayoutPart& part);
  ShapeEntry& shape_of(const StyledText& key, std::size_t hash, IdentityPtr identity);
  /**
   * Makes a line's quads. Without `leave_out` it stops at the first glyph that finds the atlas
   * full; with it, it goes on without that glyph. Returns whether every glyph was placed.
   */
  bool fill(const LayoutEntry& entry, const Line& line, bool leave_out,
            std::vector<GlyphQuad>& quads);
  bool place_run(std::span<const ParagraphGlyph> glyphs, std::uint32_t face, std::int64_t pen,
                 std::int32_t size_units, bool leave_out, std::vector<GlyphQuad>& quads);

  GlyphSource* source_;
  LayoutCache cache_;
  ShapeScratch shape_scratch_;
  std::vector<DirectionRun> direction_scratch_;
  ParagraphLines lines_scratch_;
  std::vector<PixelRect> ink_scratch_;
  std::uint64_t hits_ = 0;
  std::uint64_t shaped_ = 0;
};

}  // namespace scx::text
