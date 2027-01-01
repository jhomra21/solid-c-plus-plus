#pragma once

#include <cstddef>
#include <cstdint>
#include <iterator>
#include <list>
#include <unordered_map>
#include <utility>

namespace scx::text {

struct CacheEntry {
  std::size_t hash = 0;
  std::size_t bytes = 0;
  /** The cache's clock when it was last used. */
  std::uint64_t used = 0;
  /** The frame it was last used in. */
  std::uint64_t frame = 0;
  /** Its text got other lines in a later frame, so it is the first to go. */
  bool left = false;
};

/** What a list node, its index entry and the allocator cost for one entry. */
inline constexpr std::size_t kNodeBytes = 128;

/**
 * Entries in order of use, found by hash. Entries never move in memory. The ones that were left
 * behind are in an order of their own, so the first to go is found without a search.
 */
template <typename Entry>
class EntryList {
 public:
  /** The entry with this hash that `matches`, or null. */
  template <typename Matches>
  Entry* find(std::size_t hash, Matches matches) {
    const auto [first, last] = index_.equal_range(hash);

    for (auto at = first; at != last; ++at) {
      if (matches(std::as_const(*at->second))) {
        Entries& in = list_of(*at->second);

        in.splice(in.begin(), in, at->second);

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

  void leave(Entry& entry) { move(entry, true); }
  void come_back(Entry& entry) { move(entry, false); }

  /** The least recently used entry that was not left behind, or null. */
  Entry* oldest() { return entries_.empty() ? nullptr : &entries_.back(); }

  /** The one that was left behind first, or null. */
  Entry* oldest_left() { return left_.empty() ? nullptr : &left_.back(); }

  void drop(const Entry& entry) {
    const auto at = place_of(entry);
    const auto place = at->second;
    Entries& in = list_of(entry);

    index_.erase(at);
    in.erase(place);
  }

  std::size_t size() const { return entries_.size() + left_.size(); }

  void clear() {
    index_.clear();
    entries_.clear();
    left_.clear();
  }

 private:
  // PERF: as in TextCache, a hit moves the entry to the front with an O(1) splice, and the index,
  // the layouts handed out and their spans hold addresses that must survive that move.
  using Entries = std::list<Entry>;
  using Index = std::unordered_multimap<std::size_t, typename Entries::iterator>;

  Entries& list_of(const Entry& entry) { return entry.left ? left_ : entries_; }

  Index::iterator place_of(const Entry& entry) {
    auto at = index_.equal_range(entry.hash).first;

    while (&*at->second != &entry) ++at;

    return at;
  }

  void move(Entry& entry, bool left) {
    Entries& from = list_of(entry);
    Entries& to = left ? left_ : entries_;

    to.splice(to.begin(), from, place_of(entry)->second);
    entry.left = left;
  }

  Entries entries_;
  Entries left_;
  Index index_;
};

template <typename Entry>
struct Versions;

/** An entry made from a text for one of several line specs. */
template <typename Entry>
struct VersionedEntry : CacheEntry {
  Versions<Entry>* versions = nullptr;
  /** Its neighbours among the versions not left behind, in order of use. */
  Entry* newer = nullptr;
  Entry* older = nullptr;

 private:
  friend Entry;

  VersionedEntry() = default;
};

/** The entries of one text. */
template <typename Entry>
struct Versions {
  std::size_t text_hash = 0;
  std::size_t count = 0;
  /** The ends of the chain of those not left behind. */
  Entry* newest = nullptr;
  Entry* oldest = nullptr;
};

/** What the record of a text costs. Counted for each of its entries, of which most texts have one.
 */
inline constexpr std::size_t kVersionsBytes = 96;

/**
 * Entries of texts that are laid out for one line spec after another, as in a window that is
 * resized. When a text gets an entry that it did not have in use, its entries that no frame since
 * an earlier one used are left behind. Two texts with one hash count as one text here, which only
 * changes what is dropped first.
 */
template <typename Entry>
class VersionedList {
 public:
  template <typename Matches>
  Entry* find(std::size_t hash, Matches matches) {
    return entries_.find(hash, matches);
  }

  Entry& add(std::size_t hash, std::size_t text_hash) {
    Entry& made = entries_.add(hash);
    Versions<Entry>& versions = texts_[text_hash];

    versions.text_hash = text_hash;
    ++versions.count;
    made.versions = &versions;
    link(made);

    return made;
  }

  /** Takes note that an entry was used in this frame. */
  void touch(Entry& entry, std::uint64_t frame) {
    entry.frame = frame;

    if (!entry.left) {
      unlink(entry);
      link(entry);

      return;
    }

    entries_.come_back(entry);
    link(entry);
    leave_older(entry);
  }

  /** Leaves the versions behind that were not used in the frame `entry` is used in. */
  void leave_older(const Entry& entry) {
    const Versions<Entry>& versions = *entry.versions;

    while (versions.oldest->frame != entry.frame) {
      Entry& old = *versions.oldest;

      unlink(old);
      entries_.leave(old);
    }
  }

  /** The version of a text that was used last, or null. */
  const Entry* newest(std::size_t text_hash) const {
    const auto found = texts_.find(text_hash);

    return found == texts_.end() ? nullptr : found->second.newest;
  }

  Entry* oldest() { return entries_.oldest(); }
  Entry* oldest_left() { return entries_.oldest_left(); }

  void drop(Entry& entry) {
    Versions<Entry>& versions = *entry.versions;

    if (!entry.left) unlink(entry);
    --versions.count;

    if (versions.count == 0) texts_.erase(versions.text_hash);
    entries_.drop(entry);
  }

  std::size_t size() const { return entries_.size(); }

  void clear() {
    entries_.clear();
    texts_.clear();
  }

 private:
  void link(Entry& entry) {
    Versions<Entry>& versions = *entry.versions;

    entry.older = versions.newest;
    (versions.newest != nullptr ? versions.newest->newer : versions.oldest) = &entry;
    versions.newest = &entry;
  }

  void unlink(Entry& entry) {
    Versions<Entry>& versions = *entry.versions;

    (entry.newer != nullptr ? entry.newer->older : versions.newest) = entry.older;
    (entry.older != nullptr ? entry.older->newer : versions.oldest) = entry.newer;
    entry.newer = nullptr;
    entry.older = nullptr;
  }

  EntryList<Entry> entries_;
  std::unordered_map<std::size_t, Versions<Entry>> texts_;
};

}  // namespace scx::text
