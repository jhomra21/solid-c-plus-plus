#pragma once

#include <cstddef>
#include <cstdint>
#include <list>
#include <string>
#include <unordered_map>
#include <vector>

#include "scx/text/font_engine.h"

namespace scx::text {

/** One glyph as shaping placed it: glyph id and whole-pixel position relative to the pen origin. */
struct ShapedGlyph {
  std::uint32_t id = 0;
  float x = 0;
  float y = 0;
};

/** What a shaped line depends on: its text, the face, and the pixel size in 26.6 units. */
struct TextKey {
  std::string text;
  std::uint32_t face = 0;
  std::uint32_t units = 0;

  bool operator==(const TextKey&) const = default;
};

std::size_t hash_of(const TextKey& key);

/**
 * One shaped line. `layout` holds the advance, ascent and descent from shaping; its glyph quads are
 * made on demand and are good only while `quads_epoch` is the engine's text epoch.
 */
struct CachedLine {
  std::uint64_t id = 0;
  TextKey key;
  std::vector<ShapedGlyph> glyphs;
  TextLayout layout;
  std::uint32_t quads_epoch = 0;
  std::size_t bytes = 0;
};

/**
 * A byte-budgeted LRU of shaped lines, found by key or by the id a node remembers. Inserting or
 * resizing an entry evicts the least recently used ones until the total fits the budget, except
 * the entry just touched, so a single line larger than the budget is kept until the next insert.
 * Pointers to entries stay valid until that entry is evicted or the cache is cleared.
 */
class TextCache {
 public:
  explicit TextCache(std::size_t budget_bytes) : budget_(budget_bytes) {
    by_key_.reserve(kInitialBuckets);
    by_id_.reserve(kInitialBuckets);
  }

  /** Counts a hit and makes the entry the most recent. */
  CachedLine* find(const TextKey& key);
  CachedLine* find(std::uint64_t id);

  /** Counts a miss. The entry's id is set here. */
  CachedLine& insert(CachedLine line);

  /** Re-counts an entry's bytes after its quads were made, then evicts to the budget. */
  void refresh(CachedLine& line);

  /** Drops every entry without counting evictions. */
  void clear();

  /** Evicts to the new budget, `keep` excepted: the line a caller is about to be given. */
  void set_budget(std::size_t budget_bytes, const CachedLine* keep = nullptr);
  TextCacheStats stats() const;

 private:
  /** Enough for a few thousand lines with no rehash while a large scene is first laid out. */
  static constexpr std::size_t kInitialBuckets = 16384;

  // PERF: the LRU moves an entry to the front on every hit with an O(1) splice, and both lookup
  // tables and every caller hold pointers or iterators into it that must survive that move. A
  // vector or deque would invalidate them.
  using Lines = std::list<CachedLine>;

  void touch(Lines::iterator entry);
  void erase(Lines::iterator entry);
  void evict_to_budget(const CachedLine* keep);

  Lines lines_;
  std::unordered_multimap<std::size_t, Lines::iterator> by_key_;
  std::unordered_map<std::uint64_t, Lines::iterator> by_id_;
  std::size_t budget_;
  std::size_t bytes_ = 0;
  std::uint64_t last_id_ = 0;
  std::uint64_t hits_ = 0;
  std::uint64_t misses_ = 0;
  std::uint64_t evictions_ = 0;
};

}  // namespace scx::text
