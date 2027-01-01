#include "text_cache.h"

#include <functional>
#include <string_view>
#include <utility>

namespace scx::text {

namespace {

/** What the two index entries and the list node of one line cost besides its own vectors. */
constexpr std::size_t kIndexBytes = 128;

constexpr std::size_t kHashMix = 0x9e3779b97f4a7c15ULL;

std::size_t bytes_of(const CachedLine& line) {
  return sizeof(CachedLine) + kIndexBytes + line.key.text.capacity() +
         (line.glyphs.capacity() * sizeof(ShapedGlyph)) +
         (line.layout.glyphs.capacity() * sizeof(GlyphQuad));
}

}  // namespace

std::size_t hash_of(const TextKey& key) {
  std::size_t seed = std::hash<std::string_view>{}(key.text);

  seed ^= key.face + kHashMix + (seed << 6U) + (seed >> 2U);
  seed ^= key.units + kHashMix + (seed << 6U) + (seed >> 2U);

  return seed;
}

void TextCache::touch(Lines::iterator entry) { lines_.splice(lines_.begin(), lines_, entry); }

CachedLine* TextCache::find(const TextKey& key) {
  const auto [first, last] = by_key_.equal_range(hash_of(key));

  for (auto at = first; at != last; ++at) {
    if (at->second->key == key) {
      ++hits_;
      touch(at->second);

      return &*at->second;
    }
  }

  return nullptr;
}

CachedLine* TextCache::find(std::uint64_t id) {
  const auto found = by_id_.find(id);

  if (found == by_id_.end()) return nullptr;
  ++hits_;
  touch(found->second);

  return &*found->second;
}

CachedLine& TextCache::insert(CachedLine line) {
  ++misses_;
  line.id = ++last_id_;
  line.bytes = bytes_of(line);
  lines_.push_front(std::move(line));
  const auto entry = lines_.begin();

  by_key_.emplace(hash_of(entry->key), entry);
  by_id_.emplace(entry->id, entry);
  bytes_ += entry->bytes;
  evict_to_budget(&*entry);

  return *entry;
}

void TextCache::refresh(CachedLine& line) {
  bytes_ -= line.bytes;
  line.bytes = bytes_of(line);
  bytes_ += line.bytes;
  evict_to_budget(&line);
}

void TextCache::erase(Lines::iterator entry) {
  const auto [first, last] = by_key_.equal_range(hash_of(entry->key));

  for (auto at = first; at != last; ++at) {
    if (at->second == entry) {
      by_key_.erase(at);

      break;
    }
  }

  by_id_.erase(entry->id);
  bytes_ -= entry->bytes;
  lines_.erase(entry);
}

void TextCache::evict_to_budget(const CachedLine* keep) {
  while (bytes_ > budget_ && !lines_.empty()) {
    const auto oldest = std::prev(lines_.end());

    if (&*oldest == keep) return;
    erase(oldest);
    ++evictions_;
  }
}

void TextCache::clear() {
  lines_.clear();
  by_key_.clear();
  by_id_.clear();
  bytes_ = 0;
}

void TextCache::set_budget(std::size_t budget_bytes, const CachedLine* keep) {
  budget_ = budget_bytes;
  evict_to_budget(keep);
}

TextCacheStats TextCache::stats() const {
  return {
      .hits = hits_,
      .misses = misses_,
      .evictions = evictions_,
      .entries = lines_.size(),
      .bytes = bytes_,
      .budget_bytes = budget_,
  };
}

}  // namespace scx::text
