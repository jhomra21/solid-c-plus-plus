#pragma once

#include <cstddef>
#include <cstdint>
#include <list>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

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
    return fonts_epoch_ == key.fonts_epoch && style_ == key.style && text_ == key.text;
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

struct CacheEntry {
  std::size_t hash = 0;
  std::size_t bytes = 0;
  /** The cache's clock when it was last used. */
  std::uint64_t used = 0;
  /** The frame it was last used in. */
  std::uint64_t frame = 0;
};

/** A paragraph's shape, found by its identity. */
struct ShapeEntry : CacheEntry {
  IdentityPtr identity;
  ShapedParagraph shape;
};

/** The lines of one paragraph of a text with several. */
struct LinesEntry : CacheEntry {
  IdentityPtr identity;
  ParagraphSpec spec;
  ParagraphLines lines;
};

/** The glyph quads of one line, good while `epoch` is the atlas's. */
struct PaintedLine {
  std::uint32_t epoch = 0;
  /** Set when a glyph did not fit the atlas: the next frame tries again. */
  std::uint64_t incomplete_in = 0;
  std::vector<GlyphQuad> quads;
};

/** The quads of a layout's painted lines, found by the layout's id. */
struct PaintEntry : CacheEntry {
  std::vector<PaintedLine> lines;
};

/** The paragraph that a layout's runs from `first_run` on belong to. */
struct LayoutPart {
  IdentityPtr paragraph;
  std::uint32_t first_run = 0;
};

/** One text broken and aligned for one `LineSpec`. It needs no shape to be measured. */
struct LayoutEntry : CacheEntry {
  LayoutEntry() : view(*this) {}

  std::uint64_t id = 0;
  IdentityPtr identity;
  LineSpec spec;
  /** The text went on past `kMaxLayoutBytes`. */
  bool cut = false;
  bool truncated = false;
  Layouter* owner = nullptr;
  std::vector<Line> lines;
  std::vector<VisualRun> runs;
  std::vector<LayoutPart> parts;
  PixelSize size;
  PixelRect ink;
  Layout view;
};

std::size_t hash_of(const StyledText& key);

/** What a list node, its index entry and the allocator cost for one entry. */
inline constexpr std::size_t kNodeBytes = 128;

/** Entries in order of use, found by hash. Entries never move in memory. */
template <typename Entry>
class EntryList {
 public:
  /** The entry with this hash that `matches`, or null. */
  template <typename Matches>
  Entry* find(std::size_t hash, Matches matches) {
    const auto [first, last] = index_.equal_range(hash);

    for (auto at = first; at != last; ++at) {
      if (matches(std::as_const(*at->second))) {
        entries_.splice(entries_.begin(), entries_, at->second);

        return &*at->second;
      }
    }

    return nullptr;
  }

  Entry& add(std::size_t hash) {
    Entry& made = entries_.emplace_front();

    made.hash = hash;
    index_.emplace(hash, entries_.begin());

    return made;
  }

  /** The least recently used entry, or null. */
  const Entry* oldest() const { return entries_.empty() ? nullptr : &entries_.back(); }

  /** Drops the least recently used entry and returns the bytes it was counted as. */
  std::size_t drop_oldest() {
    const auto entry = std::prev(entries_.end());
    const auto [first, last] = index_.equal_range(entry->hash);
    const std::size_t bytes = entry->bytes;

    for (auto at = first; at != last; ++at) {
      if (at->second == entry) {
        index_.erase(at);

        break;
      }
    }

    entries_.erase(entry);

    return bytes;
  }

  std::size_t size() const { return entries_.size(); }

  void clear() {
    index_.clear();
    entries_.clear();
  }

 private:
  // PERF: as in TextCache, a hit moves the entry to the front with an O(1) splice, and the index,
  // the layouts handed out and their spans hold addresses that must survive that move.
  using Entries = std::list<Entry>;

  Entries entries_;
  std::unordered_multimap<std::size_t, typename Entries::iterator> index_;
};

/**
 * The shapes, lines, layouts and quads of laid-out texts (plans/phase-3-design.md, 4.1.7). Over its
 * room it drops what can be made again from a kept key first, shapes and quads, oldest first, and
 * lines and layouts only when none of those is left that this frame does not use.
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

  /** Each is used this frame, and counted by `resize` once it is filled. */
  ShapeEntry& add_shape(std::size_t hash) { return used(shapes_.add(hash)); }
  LinesEntry& add_lines(std::size_t hash) { return used(lines_.add(hash)); }
  LayoutEntry& add_layout(std::size_t hash);
  PaintEntry& add_paint(std::uint64_t layout_id) { return used(paints_.add(layout_id)); }

  IdentityPtr make_identity(const StyledText& key, std::size_t hash);

  void resize(ShapeEntry& entry);
  void resize(LinesEntry& entry);
  void resize(LayoutEntry& entry);
  void resize(PaintEntry& entry);

  void begin_frame() { ++frame_; }
  std::uint64_t frame() const { return frame_; }

  /** Drops entries until `bytes()` fits, or only what this frame uses is left. */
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

  template <typename A, typename B>
  bool drop_older(EntryList<A>& a, EntryList<B>& b, bool even_if_used);

  void count(CacheEntry& entry, std::size_t bytes);

  /** Before the entries, whose identities count themselves out of it. */
  std::size_t identity_bytes_ = 0;
  std::size_t entry_bytes_ = 0;
  std::uint64_t clock_ = 0;
  std::uint64_t frame_ = 1;
  std::uint64_t last_id_ = 0;
  std::uint64_t evictions_ = 0;
  EntryList<ShapeEntry> shapes_;
  EntryList<LinesEntry> lines_;
  EntryList<LayoutEntry> layouts_;
  EntryList<PaintEntry> paints_;
};

}  // namespace scx::text
