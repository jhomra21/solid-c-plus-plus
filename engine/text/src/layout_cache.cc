#include "layout_cache.h"

#include <bit>
#include <functional>
#include <limits>
#include <utility>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/text/limits.h"

namespace scx::text {

namespace {

/** The memory of a shape that is kept for the next one is not counted, so it is a label's at most.
 */
constexpr std::size_t kMostEmptied = 4096;

constexpr std::size_t kHashMix = 0x9e3779b97f4a7c15ULL & std::numeric_limits<std::size_t>::max();

std::size_t mixed(std::size_t seed, std::size_t value) {
  return seed ^ (value + kHashMix + (seed << 6U) + (seed >> 2U));
}

// A line spec is part of the index hash, so a text with the layouts of many widths is not walked.

std::size_t hash_with(std::size_t seed, const LineSpec& spec, bool cut) {
  const bool no_width = planted::active(planted::kLineCacheIgnoresWidth);

  seed = mixed(seed, no_width ? 0 : static_cast<std::uint32_t>(spec.width_px));
  seed = mixed(seed, std::bit_cast<std::uint32_t>(spec.line_height_px));
  seed = mixed(seed, static_cast<std::uint32_t>(spec.break_size_units));
  seed = mixed(seed, static_cast<std::uint32_t>(spec.break_width_units));
  seed = mixed(seed, spec.max_lines);
  seed = mixed(seed, static_cast<std::size_t>(spec.wrap));
  seed = mixed(seed, static_cast<std::size_t>(spec.align));
  seed = mixed(seed, static_cast<std::size_t>(spec.overflow));

  return mixed(seed, static_cast<std::size_t>(cut));
}

/** Whether a layout was broken as asked. */
bool is_broken_as(const LayoutEntry& entry, LineSpec spec) {
  if (planted::active(planted::kLineCacheIgnoresWidth)) spec.width_px = entry.spec.width_px;

  return entry.spec == spec;
}

/** The same for the layout that a ref names. */
bool is_named_as(const LayoutEntry& entry, StyledText key, LineSpec spec) {
  if (planted::active(planted::kRebreakKeepsOldAlign)) spec.align = entry.spec.align;

  if (planted::active(planted::kRefKeepsOldStyle)) key.style = entry.identity->key().style;

  return entry.spec == spec && entry.identity->is(key);
}

std::size_t hash_with(std::size_t seed, const ParagraphSpec& spec) {
  // Both halves, as std::size_t has 32 bits in WebAssembly.
  const auto width = static_cast<std::uint64_t>(spec.width_units);

  seed = mixed(seed, static_cast<std::uint32_t>(width));
  seed = mixed(seed, static_cast<std::uint32_t>(width >> 32U));
  seed = mixed(seed, static_cast<std::uint32_t>(spec.break_size_units));
  seed = mixed(seed, spec.max_lines);
  seed = mixed(seed, static_cast<std::size_t>(spec.wrap));
  seed = mixed(seed, static_cast<std::size_t>(spec.overflow));

  return mixed(seed, static_cast<std::size_t>(spec.text_follows));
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
  ShapeEntry* const found =
      shapes_.find(hash, [&](const ShapeEntry& entry) { return entry.identity->is(key); });

  if (found == nullptr) return nullptr;

  if (found->left) shapes_.come_back(*found);

  return &used(*found);
}

void LayoutCache::spare_shape(const TextIdentity& text) {
  ShapeEntry* const made = shapes_.peek(
      text.hash(), [&](const ShapeEntry& entry) { return entry.identity.get() == &text; });

  if (made == nullptr || made->has_room) return;
  made->spare = ++last_spare_;
  std::size_t& place = nth(spares_, last_spare_ % kSpareShapes);
  const std::size_t before = std::exchange(place, text.hash());

  if (last_spare_ <= kSpareShapes) return;

  ShapeEntry* const old = shapes_.peek(before, [&](const ShapeEntry& entry) {
    return entry.spare == last_spare_ - kSpareShapes && !entry.has_room;
  });

  if (old == nullptr) return;
  entry_bytes_ -= old->bytes;

  if (old->shape.bytes() <= kMostEmptied) emptied_ = std::move(old->shape);
  shapes_.drop(*old);
}

ShapeEntry& LayoutCache::add_shape(std::size_t hash) {
  ShapeEntry& made = used(shapes_.add(hash));

  made.shape = std::exchange(emptied_, {});

  return made;
}

void LayoutCache::leave_shape(const TextIdentity& text) {
  ShapeEntry* const found = shapes_.find(
      text.hash(), [&](const ShapeEntry& entry) { return entry.identity.get() == &text; });

  if (found != nullptr && !found->left) shapes_.leave(*found);
}

template <typename Entry>
Entry* LayoutCache::used(VersionedList<Entry>& list, Entry* entry) {
  if (entry == nullptr) return nullptr;
  entry->used = ++clock_;
  list.touch(*entry, frame_);

  return entry;
}

template <typename Entry>
Entry& LayoutCache::added(VersionedList<Entry>& list, Entry& entry) {
  used(entry);
  list.leave_older(entry);

  return entry;
}

LinesEntry* LayoutCache::find_lines(const StyledText& key, const ParagraphSpec& spec,
                                    std::size_t hash) {
  return used(lines_, lines_.find(hash_with(hash, spec), [&](const LinesEntry& entry) {
    return entry.spec == spec && entry.identity->is(key);
  }));
}

LayoutEntry* LayoutCache::find_layout(const StyledText& key, const LineSpec& spec, bool cut,
                                      std::size_t hash) {
  return used(layouts_, layouts_.find(hash_with(hash, spec, cut), [&](const LayoutEntry& entry) {
    return is_broken_as(entry, spec) && entry.cut == cut && entry.identity->is(key);
  }));
}

LayoutEntry* LayoutCache::find_ref(const LayoutRef& ref, const StyledText& key,
                                   const LineSpec& spec, bool cut) {
  return used(layouts_, layouts_.find(ref.hash, [&](const LayoutEntry& entry) {
    return entry.id == ref.id && entry.cut == cut && is_named_as(entry, key, spec);
  }));
}

LayoutEntry* LayoutCache::find_named(const LayoutRef& ref, const TextStyle& style,
                                     std::uint32_t fonts_epoch, const LineSpec& spec) {
  if (ref.id == 0) return nullptr;

  return used(layouts_, layouts_.find(ref.hash, [&](const LayoutEntry& entry) {
    return entry.id == ref.id && entry.spec == spec &&
           entry.identity->is_styled(style, fonts_epoch);
  }));
}

LayoutEntry* LayoutCache::find_named(const LayoutRef& ref) {
  if (ref.id == 0) return nullptr;
  const auto named = [&](const LayoutEntry& entry) { return entry.id == ref.id; };
  LayoutEntry* const found = layouts_.peek(ref.hash, named);

  if (found == nullptr || VersionedList<LayoutEntry>::note(*found, frame_)) return found;

  return used(layouts_, layouts_.find(ref.hash, named));
}

PaintEntry* LayoutCache::find_paint(std::uint64_t layout_id) {
  return used(
      paints_.find(static_cast<std::size_t>(layout_id), [](const PaintEntry&) { return true; }));
}

LinesEntry& LayoutCache::add_lines(const ParagraphSpec& spec, std::size_t hash) {
  LinesEntry& made = added(lines_, lines_.add(hash_with(hash, spec), hash));

  made.spec = spec;

  return made;
}

LayoutEntry& LayoutCache::add_layout(const LineSpec& spec, bool cut, std::size_t hash) {
  LayoutEntry& made = added(layouts_, layouts_.add(hash_with(hash, spec, cut), hash));

  made.id = ++last_id_;
  made.spec = spec;
  made.cut = cut;

  return made;
}

PaintEntry& LayoutCache::add_paint(const LayoutEntry& layout) {
  PaintEntry& made = used(paints_.add(static_cast<std::size_t>(layout.id)));

  made.lines.resize(layout.lines.size());
  count(made, sizeof(PaintEntry) + kNodeBytes + (made.lines.capacity() * sizeof(PaintedLine)));

  return made;
}

void LayoutCache::repaint(CacheEntry& entry, const PaintedLine& line, std::size_t before) {
  count(entry, entry.bytes + (line.quads.capacity() * sizeof(PlacedGlyph)) -
                   (before * sizeof(PlacedGlyph)));
}

IdentityPtr LayoutCache::find_identity(const StyledText& key, std::size_t hash) const {
  const LayoutEntry* newest = layouts_.newest(hash);

  return newest != nullptr && newest->identity->is(key) ? newest->identity : nullptr;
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
  count(entry, sizeof(LinesEntry) + kNodeBytes + kVersionsBytes + entry.lines.bytes());
}

void LayoutCache::resize(LayoutEntry& entry) {
  count(entry, sizeof(LayoutEntry) + kNodeBytes + kVersionsBytes +
                   (entry.lines.capacity() * sizeof(Line)) +
                   (entry.runs.capacity() * sizeof(VisualRun)) +
                   (entry.parts.capacity() * sizeof(LayoutPart)));
}

void LayoutCache::forget(const CacheEntry& entry) {
  entry_bytes_ -= entry.bytes;
  ++evictions_;
}

void LayoutCache::drop(ShapeEntry& entry) {
  forget(entry);
  shapes_.drop(entry);
}

void LayoutCache::drop(LinesEntry& entry) {
  forget(entry);
  lines_.drop(entry);
}

void LayoutCache::drop(LayoutEntry& entry) {
  if (entry.lines.size() > 1) {
    if (PaintEntry* paint = find_paint(entry.id); paint != nullptr) drop(*paint);
  }

  forget(entry);
  layouts_.drop(entry);
}

void LayoutCache::drop(PaintEntry& entry) {
  forget(entry);
  paints_.drop(entry);
}

// An entry that this frame used is the last of its list only when every other one was used too, or
// was moved up in this frame. Those wait for the next frame.

template <typename Entry>
Entry* LayoutCache::oldest_of(EntryList<Entry>& list, bool even_if_used) {
  Entry* const last = list.oldest();
  const bool may = last != nullptr && (last->frame != frame_ || (even_if_used && list.size() > 1));

  return may ? last : nullptr;
}

template <typename Entry>
Entry* LayoutCache::oldest_of(VersionedList<Entry>& list, bool even_if_used) {
  Entry* const last = list.oldest(frame_, [&](Entry& entry) { entry.used = ++clock_; });
  const bool may = last != nullptr && (last->frame != frame_ || (even_if_used && list.size() > 1));

  return may ? last : nullptr;
}

template <typename A, typename B>
bool LayoutCache::drop_older(A& a, B& b, bool even_if_used) {
  auto* const from_a = oldest_of(a, even_if_used);
  auto* const from_b = oldest_of(b, even_if_used);

  if (from_a == nullptr && from_b == nullptr) return false;

  if (from_a != nullptr && (from_b == nullptr || from_a->used < from_b->used)) {
    shrink(*from_a);
  } else {
    shrink(*from_b);
  }

  return true;
}

void LayoutCache::shrink(LayoutEntry& entry) {
  if (entry.only.quads.capacity() == 0) {
    drop(entry);

    return;
  }

  const std::size_t before = entry.only.quads.capacity();

  entry.only = {};
  repaint(entry, entry.only, before);
}

bool LayoutCache::drop_left() {
  LinesEntry* const lines = lines_.oldest_left();
  LayoutEntry* const layout = layouts_.oldest_left();

  if (lines == nullptr && layout == nullptr) return false;

  if (lines != nullptr && (layout == nullptr || lines->used < layout->used)) {
    drop(*lines);
  } else {
    drop(*layout);
  }

  return true;
}

bool LayoutCache::drop_left_shape() {
  ShapeEntry* const shape = shapes_.oldest_left();

  if (shape == nullptr || shape->frame == frame_) return false;
  drop(*shape);

  return true;
}

void LayoutCache::trim(std::size_t room) {
  while (bytes() > room &&
         (drop_left() || drop_left_shape() || drop_older(shapes_, paints_, false) ||
          drop_older(lines_, layouts_, false))) {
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
