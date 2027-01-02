#pragma once

#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

#include "caret.h"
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
                          PlacedGlyph& quad) = 0;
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

  /** What `layout` would find, without keeping the layout. */
  TextMeasure measure_lines(std::string_view text, const TextStyle& style, const LineSpec& spec);

  /** The layout of a ref whose text has not changed, or null. */
  const Layout* cached(const LayoutRef& ref, const TextStyle& style, const LineSpec& spec);

  /** The same when nothing else has changed either. */
  const Layout* cached(const LayoutRef& ref);

  /** Whether texts are painted at the size they are measured at. */
  void paints_as_measured(bool same) { paints_as_measured_ = same; }

  std::span<const PlacedGlyph> glyphs(LayoutEntry& entry, const Line& line);
  std::span<const PlacedGlyph> ready_glyphs(const LayoutEntry& entry) const;

  // What `Layout` has under the same names (caret.cc). Nothing of it is kept: each call walks the
  // clusters of the lines it is about.
  std::span<const CaretStop> stops(const LayoutEntry& entry, const Line& line);
  Caret hit(const LayoutEntry& entry, std::int32_t x, std::int32_t y);
  PixelRect caret_rect(const LayoutEntry& entry, const Caret& caret);
  void selection_rects(const LayoutEntry& entry, std::uint32_t from, std::uint32_t to,
                       std::vector<PixelRect>& out);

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
  std::uint64_t texts_read() const { return texts_read_; }

 private:
  const LayoutEntry& find_or_make(const StyledText& key, const LineSpec& spec, bool cut,
                                  const LayoutRef* ref);
  LayoutEntry& make(const StyledText& key, const LineSpec& spec, bool cut, std::size_t hash);
  /** Breaks the text of `key` into an entry that has its spec. */
  void fill_lines(LayoutEntry& entry, const StyledText& key, std::size_t hash, IdentityPtr known);
  void add_paragraphs(LayoutEntry& entry, std::string_view text);
  const ParagraphLines& lines_of(const StyledText& key, const ParagraphSpec& spec,
                                 LayoutPart& part);
  const ParagraphLines& break_lines(const StyledText& key, const ParagraphSpec& spec,
                                    std::size_t hash, LayoutPart& part);
  /** Lets the shape of a label go that is painted at another size than it is measured at. Returns
   * false for any other text. */
  bool spare_shape(const LayoutEntry& entry);
  /** Its quads are in the atlas as it is now. */
  bool is_fresh(const PaintedLine& line) const;
  /** A text of one line has its quads, and its shape is the first to go. */
  void leave_shape(const LayoutEntry& entry, const Line& line);
  /** Before a paragraph is broken or cut for a room, if the spec has one. */
  void note_room(ShapeEntry& entry, std::string_view text, const ParagraphSpec& spec);
  /** A shape with the ellipsis of its size, when the lines may need one. */
  SizedParagraph sized(const ShapeEntry& shape, const TextStyle& style,
                       const ParagraphSpec& spec) const;
  ShapeEntry& shape_of(const StyledText& key, std::size_t hash, IdentityPtr identity);
  /** The quads of one line of a layout with more than one, which may be empty or old. */
  PaintedLine& painted_line(const LayoutEntry& entry, const Line& line);
  /** The paragraph of a line that has runs, and its shape, made again if it was dropped. */
  static const LayoutPart& part_of(const LayoutEntry& entry, const Line& line);
  const ShapedParagraph& shape_of(const LayoutPart& part);
  /** A line's clusters from left to right, good until the next call. */
  std::span<const LineCell> cells(const LayoutEntry& entry, const Line& line);
  /**
   * Makes a line's quads. Without `leave_out` it stops at the first glyph that finds the atlas
   * full; with it, it goes on without that glyph. Returns whether every glyph was placed.
   */
  bool fill(const LayoutEntry& entry, const Line& line, bool leave_out,
            std::vector<PlacedGlyph>& quads);
  bool place_run(std::span<const ParagraphGlyph> glyphs, const VisualRun& run, std::uint32_t face,
                 std::int32_t size_units, bool leave_out, std::vector<PlacedGlyph>& quads);

  GlyphSource* source_;
  LayoutCache cache_;
  ShapeScratch shape_scratch_;
  std::vector<DirectionRun> direction_scratch_;
  ParagraphLines lines_scratch_;
  LayoutEntry measured_scratch_;
  bool paints_as_measured_ = true;
  std::vector<PixelRect> ink_scratch_;
  std::vector<LineCell> cell_scratch_;
  std::vector<CaretStop> stop_scratch_;
  std::uint64_t hits_ = 0;
  std::uint64_t shaped_ = 0;
  std::uint64_t texts_read_ = 0;
};

}  // namespace scx::text
