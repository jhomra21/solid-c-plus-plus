#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <unordered_map>
#include <utility>
#include <vector>

#include "scx/core/nth.h"

namespace scx::text {

struct CacheEntry {
  std::size_t hash = 0;
  std::size_t bytes = 0;
  /** The cache's clock when it was last used. */
  std::uint64_t used = 0;
  /** The frame it was last used in. */
  std::uint64_t frame = 0;
  /** It is the first to go: nothing is expected to ask for it again. */
  bool left = false;
};

template <typename Entry>
class EntryList;

template <typename Entry>
struct VersionedEntry;

/** An entry with its own places in the list, so each text costs one allocation and not three. */
template <typename Entry>
struct ListedEntry : CacheEntry {
 private:
  friend Entry;
  friend class EntryList<Entry>;
  friend struct VersionedEntry<Entry>;

  ListedEntry() = default;

  /** The next one with the same place in the index. */
  std::unique_ptr<Entry> chained_;
  /** Its neighbours in order of use. */
  Entry* before_ = nullptr;
  Entry* after_ = nullptr;
};

/** What the allocator and the index cost for one entry. */
inline constexpr std::size_t kNodeBytes = 32;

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
    if (index_.empty()) return nullptr;

    for (Entry* at = slot(hash).get(); at != nullptr; at = at->chained_.get()) {
      if (at->hash == hash && matches(std::as_const(*at))) {
        move_up(*at);

        return at;
      }
    }

    return nullptr;
  }

  /** The same, and the entry stays where it is in the order of use. */
  template <typename Matches>
  Entry* peek(std::size_t hash, Matches matches) {
    if (index_.empty()) return nullptr;
    Entry* at = slot(hash).get();

    while (at != nullptr && !(at->hash == hash && matches(std::as_const(*at)))) {
      at = at->chained_.get();
    }

    return at;
  }

  /** Makes an entry the one used last. */
  void move_up(Entry& entry) {
    unlink(entry);
    link(entry);
  }

  Entry& add(std::size_t hash) {
    if (size_ == index_.size()) grow();
    // PERF: one allocation for an entry that is not in the cache yet.
    auto made = std::make_unique<Entry>();
    Entry& entry = *made;

    entry.hash = hash;
    chain(std::move(made));
    link(entry);
    ++size_;

    return entry;
  }

  void leave(Entry& entry) { move(entry, true); }
  void come_back(Entry& entry) { move(entry, false); }

  /** The least recently used entry that was not left behind, or null. */
  Entry* oldest() { return entries_.last; }

  /** The one that was left behind first, or null. */
  Entry* oldest_left() { return left_.last; }

  void drop(Entry& entry) {
    unlink(entry);
    std::unique_ptr<Entry>* at = &slot(entry.hash);

    while (at->get() != &entry) at = &(*at)->chained_;
    const std::unique_ptr<Entry> dropped = std::move(*at);

    *at = std::move(dropped->chained_);
    --size_;
  }

  std::size_t size() const { return size_; }

  void clear() {
    index_.clear();
    entries_ = {};
    left_ = {};
    size_ = 0;
  }

 private:
  struct Order {
    Entry* first = nullptr;
    Entry* last = nullptr;
  };

  /** The index has a power of two of places. The upper bits join in, as hashes are mixed unevenly.
   */
  std::unique_ptr<Entry>& slot(std::size_t hash) {
    constexpr std::size_t kHalf = sizeof(std::size_t) * 4;

    return nth(index_, (hash ^ (hash >> kHalf)) & (index_.size() - 1));
  }

  void chain(std::unique_ptr<Entry> entry) {
    std::unique_ptr<Entry>& first = slot(entry->hash);

    entry->chained_ = std::move(first);
    first = std::move(entry);
  }

  void grow() {
    constexpr std::size_t kFewest = 64;
    std::vector<std::unique_ptr<Entry>> old(index_.empty() ? kFewest : index_.size() * 2);

    old.swap(index_);

    for (std::unique_ptr<Entry>& first : old) {
      while (first != nullptr) {
        std::unique_ptr<Entry> moved = std::move(first);

        first = std::move(moved->chained_);
        chain(std::move(moved));
      }
    }
  }

  void link(Entry& entry) {
    Order& order = entry.left ? left_ : entries_;

    entry.after_ = order.first;
    (order.first != nullptr ? order.first->before_ : order.last) = &entry;
    order.first = &entry;
  }

  void unlink(Entry& entry) {
    Order& order = entry.left ? left_ : entries_;

    (entry.before_ != nullptr ? entry.before_->after_ : order.first) = entry.after_;
    (entry.after_ != nullptr ? entry.after_->before_ : order.last) = entry.before_;
    entry.before_ = nullptr;
    entry.after_ = nullptr;
  }

  void move(Entry& entry, bool left) {
    unlink(entry);
    entry.left = left;
    link(entry);
  }

  std::vector<std::unique_ptr<Entry>> index_;
  Order entries_;
  Order left_;
  std::size_t size_ = 0;
};

template <typename Entry>
struct Versions;

/** An entry made from a text for one of several line specs. */
template <typename Entry>
struct VersionedEntry : ListedEntry<Entry> {
  /** The frames it was last moved up in, in the order of use of all entries and of its versions.
   * Before `frame` when it was used since and only `frame` says so. */
  std::uint64_t moved_in = 0;
  std::uint64_t version_moved_in = 0;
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
 *
 * `note` is the cheap way to use an entry, for one that is used in every frame: the frame is
 * written and both orders are left as they are, for `kFramesUnmoved` frames at most. So an order
 * can have entries near its end that were used since they were put there. Whoever takes from the
 * end moves those up first that were used in this frame or the one before, each at most once in a
 * frame. An entry used after its move but not lately is taken as it is: to move it up would put it
 * before those that are on the screen.
 */
template <typename Entry>
class VersionedList {
  /** How far the order of use can be wrong, and how many uses share the cost of a move. */
  static constexpr std::uint64_t kFramesUnmoved = 16;

 public:
  template <typename Matches>
  Entry* find(std::size_t hash, Matches matches) {
    return entries_.find(hash, matches);
  }

  template <typename Matches>
  Entry* peek(std::size_t hash, Matches matches) {
    return entries_.peek(hash, matches);
  }

  /** Takes note that an entry was used in this frame. Returns false when it has to be found with
   * `find` instead: it was left behind, or was not moved for too long. */
  static bool note(Entry& entry, std::uint64_t frame) {
    if (entry.left || frame - entry.moved_in >= kFramesUnmoved) return false;
    entry.frame = frame;

    return true;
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

  /** The same for an entry that `find` or `add` gave, which put it in front of the others. */
  void touch(Entry& entry, std::uint64_t frame) {
    entry.frame = frame;
    entry.moved_in = frame;
    entry.version_moved_in = frame;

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

    while (versions.oldest->version_moved_in != entry.frame) {
      Entry& old = *versions.oldest;

      unlink(old);

      if (old.frame == entry.frame) {
        old.version_moved_in = old.frame;
        link(old);
      } else {
        entries_.leave(old);
      }
    }
  }

  /** The version of a text that was used last, or null. */
  const Entry* newest(std::size_t text_hash) const {
    const auto found = texts_.find(text_hash);

    return found == texts_.end() ? nullptr : found->second.newest;
  }

  /** The entry to take first of those not left behind, or null. `moved` is called with each entry
   * that is moved up to find it. */
  template <typename Moved>
  Entry* oldest(std::uint64_t frame, Moved moved) {
    Entry* last = entries_.oldest();

    while (last != nullptr && last->frame > last->moved_in && last->frame + 1 >= frame) {
      last->moved_in = frame;
      entries_.move_up(*last);
      moved(*last);
      last = entries_.oldest();
    }

    return last;
  }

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
