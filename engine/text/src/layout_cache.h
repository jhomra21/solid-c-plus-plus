#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "entry_list.h"
#include "line_break.h"
#include "scx/text/paragraph.h"
#include "shape.h"

namespace scx::text {

class Layouter;

/** A text, its style and the fonts it was shaped with, as a caller gives them. */
struct StyledText {
  std::string_view text;
  TextStyle style;
  std::uint32_t fonts_epoch = 0;
};

/** A key kept by the cache. The entries made from one text share it, so its bytes are held once. */
class TextIdentity {
 public:
  /** `live_bytes` counts the identity while it exists. */
  TextIdentity(const StyledText& key, std::size_t hash, std::size_t& live_bytes);
  TextIdentity(const TextIdentity&) = delete;
  TextIdentity& operator=(const TextIdentity&) = delete;
  TextIdentity(TextIdentity&&) = delete;
  TextIdentity& operator=(TextIdentity&&) = delete;
  ~TextIdentity();

  bool is(const StyledText& key) const {
    // A key taken from this identity, as each line of a long paragraph does, is not read again.
    const bool own = text_.data() == key.text.data() && text_.size() == key.text.size();

    return fonts_epoch_ == key.fonts_epoch && style_ == key.style && (own || text_ == key.text);
  }

  bool is_styled(const TextStyle& style, std::uint32_t fonts_epoch) const {
    return fonts_epoch_ == fonts_epoch && style_ == style;
  }

  StyledText key() const { return {.text = text_, .style = style_, .fonts_epoch = fonts_epoch_}; }
  std::size_t hash() const { return hash_; }

 private:
  std::size_t bytes() const;

  std::string text_;
  TextStyle style_;
  std::uint32_t fonts_epoch_;
  std::size_t hash_;
  std::size_t* live_bytes_;
};

// PERF: a text's shape, its broken lines and its layout are evicted one by one and in any order, so
// the last one left has to free the key. The count is touched when an entry is made or dropped,
// never on a hit.
using IdentityPtr = std::shared_ptr<const TextIdentity>;

/** A paragraph's shape, found by its identity. */
struct ShapeEntry : ListedEntry<ShapeEntry> {
  /** Not 0 for a spare shape: its number among them. */
  std::uint64_t spare = 0;
  /** Lines were broken or cut for a room with it, so the next width asks for it again. */
  bool has_room = false;
  IdentityPtr identity;
  ShapedParagraph shape;
};

/** The lines of one paragraph of a text with several. */
struct LinesEntry : VersionedEntry<LinesEntry> {
  IdentityPtr identity;
  ParagraphSpec spec;
  ParagraphLines lines;
};

/** The glyph quads of one line, good while `epoch` is the atlas's. */
struct PaintedLine {
  std::uint32_t epoch = 0;
  /** Set when a glyph did not fit the atlas: the next frame tries again. */
  std::uint64_t incomplete_in = 0;
  std::vector<PlacedGlyph> quads;
};

/** The quads of the painted lines of a layout with more than one, found by the layout's id. */
struct PaintEntry : ListedEntry<PaintEntry> {
  std::vector<PaintedLine> lines;
};

/** The paragraph that a layout's runs from `first_run` on belong to, and where it starts. */
struct LayoutPart {
  IdentityPtr paragraph;
  std::uint32_t first_run = 0;
  std::uint32_t text_start = 0;
};

/** The shapes that nothing is expected to ask for and that are kept a while all the same. A parent
 * asks each child for its natural width first, and then for its lines in the room it has. */
inline constexpr std::size_t kSpareShapes = 64;

/** One text broken and aligned for one `LineSpec`. It needs no shape to be measured. */
struct LayoutEntry : VersionedEntry<LayoutEntry> {
  LayoutEntry() : view(*this) {}

  // First what paint reads of a label that did not change: it is not in the processor's cache.
  std::uint64_t id = 0;
  Layout view;
  Layouter* owner = nullptr;
  /** The quads of a layout with one line. */
  PaintedLine only;
  IdentityPtr identity;
  LineSpec spec;
  /** The text went on past `kMaxLayoutBytes`. */
  bool cut = false;
  bool truncated = false;
  std::vector<Line> lines;
  std::vector<VisualRun> runs;
  std::vector<LayoutPart> parts;
  /** Of every line. */
  std::int32_t line_height = 0;
  PixelSize size;
  std::int32_t widest_units = 0;
  LineOverhang overhang;
  bool has_rtl = false;
  PixelRect ink;
};

std::size_t hash_of(const StyledText& key);

/**
 * The shapes, lines, layouts and quads of laid-out texts (plans/phase-3-design.md, 4.1.7). Over its
 * room it drops, each oldest first:
 *
 * 1. lines and layouts that were left behind, a layout with its quads: a resize makes one for each
 *    width it passes, and nothing asks for them again;
 * 2. shapes of texts whose one line is painted, which are of use only for another width;
 * 3. other shapes and the quads of longer texts, which can be made again from a kept key;
 * 4. other lines and layouts.
 *
 * Nothing that this frame uses is dropped, except as `trim` says. A layout that is found by its ref
 * alone is only marked with the frame, and is put in its place in the order when something is
 * dropped (`VersionedList`).
 */
class LayoutCache {
 public:
  ShapeEntry* find_shape(const StyledText& key, std::size_t hash);
  LinesEntry* find_lines(const StyledText& key, const ParagraphSpec& spec, std::size_t hash);
  LayoutEntry* find_layout(const StyledText& key, const LineSpec& spec, bool cut, std::size_t hash);
  PaintEntry* find_paint(std::uint64_t layout_id);

  /** The layout a ref names, when it is the one these would find. */
  LayoutEntry* find_ref(const LayoutRef& ref, const StyledText& key, const LineSpec& spec,
                        bool cut);

  /** The same for a caller that knows the text has not changed since the ref was made. */
  LayoutEntry* find_named(const LayoutRef& ref, const TextStyle& style, std::uint32_t fonts_epoch,
                          const LineSpec& spec);

  /** The same when the style and the lines have not changed either. */
  LayoutEntry* find_named(const LayoutRef& ref);

  /** The key kept for a text that has a layout, or null. */
  IdentityPtr find_identity(const StyledText& key, std::size_t hash) const;

  /** Each is used this frame, and counted by `resize` once it is filled. `hash` is the text's. */
  ShapeEntry& add_shape(std::size_t hash);
  LinesEntry& add_lines(const ParagraphSpec& spec, std::size_t hash);
  LayoutEntry& add_layout(const LineSpec& spec, bool cut, std::size_t hash);
  /** Counted here; `repaint` counts the quads of its lines. */
  PaintEntry& add_paint(const LayoutEntry& layout);

  /** Counts the quads of one line of an entry again, which took `before` of them. */
  void repaint(CacheEntry& entry, const PaintedLine& line, std::size_t before);

  /** Lets the shape of a text go first, until it is asked for again. */
  void leave_shape(const TextIdentity& text);

  /** Takes note that the shape of a text is not needed any more, unless it `has_room`. The last
   * `kSpareShapes` of those are kept, and the others dropped within any budget. */
  void spare_shape(const TextIdentity& text);

  IdentityPtr make_identity(const StyledText& key, std::size_t hash);

  void resize(ShapeEntry& entry);
  void resize(LinesEntry& entry);
  void resize(LayoutEntry& entry);

  void begin_frame() { ++frame_; }
  std::uint64_t frame() const { return frame_; }

  /**
   * Drops entries until `bytes()` fits, or only what this frame uses is left. More than
   * `kMaxFrameOverdraftBytes` over, it drops shapes and lines this frame used too, but never the
   * shape used last: the next line painted is most likely from it.
   */
  void trim(std::size_t room);

  void clear();

  std::size_t bytes() const { return entry_bytes_ + identity_bytes_; }
  std::size_t entries() const {
    return shapes_.size() + lines_.size() + layouts_.size() + paints_.size();
  }
  std::uint64_t evictions() const { return evictions_; }

 private:
  template <typename Entry>
  Entry& used(Entry& entry) {
    entry.used = ++clock_;
    entry.frame = frame_;

    return entry;
  }

  template <typename Entry>
  Entry* used(Entry* entry) {
    return entry == nullptr ? nullptr : &used(*entry);
  }

  template <typename Entry>
  Entry* used(VersionedList<Entry>& list, Entry* entry);

  template <typename Entry>
  Entry& added(VersionedList<Entry>& list, Entry& entry);

  /** The entry that goes first of a list, when it may go. */
  template <typename Entry>
  Entry* oldest_of(EntryList<Entry>& list, bool even_if_used);
  template <typename Entry>
  Entry* oldest_of(VersionedList<Entry>& list, bool even_if_used);

  template <typename A, typename B>
  bool drop_older(A& a, B& b, bool even_if_used);

  template <typename Entry>
  void shrink(Entry& entry) {
    drop(entry);
  }

  /** The quads first: without them it still answers a measure call. */
  void shrink(LayoutEntry& entry);

  bool drop_left();
  bool drop_left_shape();

  void drop(ShapeEntry& entry);
  void drop(LinesEntry& entry);
  /** With its quads. */
  void drop(LayoutEntry& entry);
  void drop(PaintEntry& entry);

  void forget(const CacheEntry& entry);

  void count(CacheEntry& entry, std::size_t bytes);

  /** Before the entries, whose identities count themselves out of it. */
  std::size_t identity_bytes_ = 0;
  std::size_t entry_bytes_ = 0;
  std::uint64_t clock_ = 0;
  std::uint64_t frame_ = 1;
  std::uint64_t last_id_ = 0;
  std::uint64_t evictions_ = 0;
  /** Which text each spare shape is of: the one with number n is at n modulo the size. */
  std::array<std::size_t, kSpareShapes> spares_{};
  std::uint64_t last_spare_ = 0;
  /** The memory of a spare shape that was dropped, for the next one: a list that scrolls drops one
   * for each that it makes. */
  ShapedParagraph emptied_;
  EntryList<ShapeEntry> shapes_;
  VersionedList<LinesEntry> lines_;
  VersionedList<LayoutEntry> layouts_;
  EntryList<PaintEntry> paints_;
};

}  // namespace scx::text
