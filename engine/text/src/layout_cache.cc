#include "layout_cache.h"

#include <bit>
#include <functional>
#include <limits>

#include "scx/text/limits.h"

namespace scx::text {

namespace {

constexpr std::size_t kHashMix = 0x9e3779b97f4a7c15ULL & std::numeric_limits<std::size_t>::max();

std::size_t mixed(std::size_t seed, std::size_t value) {
  return seed ^ (value + kHashMix + (seed << 6U) + (seed >> 2U));
}

}  // namespace

std::size_t hash_of(const StyledText& key) {
  std::size_t seed = std::hash<std::string_view>{}(key.text);

  seed = mixed(seed, static_cast<std::uint32_t>(key.style.size_units));
  seed = mixed(seed, std::bit_cast<std::uint32_t>(key.style.weight));

  return mixed(seed, static_cast<std::size_t>(key.style.direction));
}

TextIdentity::TextIdentity(const StyledText& key, std::size_t hash, std::size_t& live_bytes)
    : text_(key.text),
      style_(key.style),
      fonts_epoch_(key.fonts_epoch),
      hash_(hash),
      live_bytes_(&live_bytes) {
  *live_bytes_ += bytes();
}

TextIdentity::~TextIdentity() { *live_bytes_ -= bytes(); }

std::size_t TextIdentity::bytes() const { return sizeof(TextIdentity) + text_.capacity(); }

ShapeEntry* LayoutCache::find_shape(const StyledText& key, std::size_t hash) {
  return used(shapes_.find(hash, [&](const ShapeEntry& entry) { return entry.identity->is(key); }));
}

LinesEntry* LayoutCache::find_lines(const StyledText& key, const ParagraphSpec& spec,
                                    std::size_t hash) {
  return used(lines_.find(hash, [&](const LinesEntry& entry) {
    return entry.spec == spec && entry.identity->is(key);
  }));
}

LayoutEntry* LayoutCache::find_layout(const StyledText& key, const LineSpec& spec, bool cut,
                                      std::size_t hash) {
  return used(layouts_.find(hash, [&](const LayoutEntry& entry) {
    return entry.spec == spec && entry.cut == cut && entry.identity->is(key);
  }));
}

LayoutEntry* LayoutCache::find_ref(const LayoutRef& ref, const StyledText& key,
                                   const LineSpec& spec, bool cut) {
  return used(layouts_.find(ref.hash, [&](const LayoutEntry& entry) {
    return entry.id == ref.id && entry.spec == spec && entry.cut == cut && entry.identity->is(key);
  }));
}

PaintEntry* LayoutCache::find_paint(std::uint64_t layout_id) {
  return used(
      paints_.find(static_cast<std::size_t>(layout_id), [](const PaintEntry&) { return true; }));
}

LayoutEntry& LayoutCache::add_layout(std::size_t hash) {
  LayoutEntry& made = used(layouts_.add(hash));

  made.id = ++last_id_;

  return made;
}

IdentityPtr LayoutCache::make_identity(const StyledText& key, std::size_t hash) {
  // PERF: one allocation for a text that is not in the cache yet; see `IdentityPtr`.
  return std::make_shared<const TextIdentity>(key, hash, identity_bytes_);
}

void LayoutCache::count(CacheEntry& entry, std::size_t bytes) {
  entry_bytes_ -= entry.bytes;
  entry.bytes = bytes;
  entry_bytes_ += bytes;
}

void LayoutCache::resize(ShapeEntry& entry) {
  count(entry, sizeof(ShapeEntry) + kNodeBytes + entry.shape.bytes());
}

void LayoutCache::resize(LinesEntry& entry) {
  count(entry, sizeof(LinesEntry) + kNodeBytes + entry.lines.bytes());
}

void LayoutCache::resize(LayoutEntry& entry) {
  count(entry, sizeof(LayoutEntry) + kNodeBytes + (entry.lines.capacity() * sizeof(Line)) +
                   (entry.runs.capacity() * sizeof(VisualRun)) +
                   (entry.parts.capacity() * sizeof(LayoutPart)));
}

void LayoutCache::resize(PaintEntry& entry) {
  std::size_t bytes =
      sizeof(PaintEntry) + kNodeBytes + (entry.lines.capacity() * sizeof(PaintedLine));

  for (const PaintedLine& line : entry.lines) bytes += line.quads.capacity() * sizeof(GlyphQuad);
  count(entry, bytes);
}

template <typename A, typename B>
bool LayoutCache::drop_older(EntryList<A>& a, EntryList<B>& b, bool even_if_used) {
  constexpr std::uint64_t kNever = std::numeric_limits<std::uint64_t>::max();

  // The oldest entry of a list was used in this frame only when all of them were.
  const auto age = [&](const CacheEntry* entry) {
    return entry != nullptr && (even_if_used || entry->frame != frame_) ? entry->used : kNever;
  };

  const std::uint64_t age_a = age(a.oldest());
  const std::uint64_t age_b = age(b.oldest());

  if (age_a == kNever && age_b == kNever) return false;
  entry_bytes_ -= age_a < age_b ? a.drop_oldest() : b.drop_oldest();
  ++evictions_;

  return true;
}

void LayoutCache::trim(std::size_t room) {
  while (bytes() > room &&
         (drop_older(shapes_, paints_, false) || drop_older(lines_, layouts_, false))) {
  }

  while (bytes() > room + kMaxFrameOverdraftBytes && drop_older(shapes_, lines_, true)) {
  }
}

void LayoutCache::clear() {
  shapes_.clear();
  lines_.clear();
  layouts_.clear();
  paints_.clear();
  entry_bytes_ = 0;
}

}  // namespace scx::text
