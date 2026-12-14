#include "scx/tree/damage.h"

#include <algorithm>
#include <cmath>
#include <span>

#include "bounds.h"
#include "dirty_runs.h"
#include "draw_items.h"
#include "scx/core/nth.h"

namespace scx::tree {

namespace {

/** The most edits the exact diff looks for before it settles for one window around all of them. */
constexpr int kMaxEdits = 64;

}  // namespace

PixelRect whole(PixelSize viewport) {
  return {
      .x = 0,
      .y = 0,
      .width = static_cast<std::int32_t>(viewport.width),
      .height = static_cast<std::int32_t>(viewport.height),
  };
}

namespace {

/**
 * Myers' shortest edit script between two lists, looking for at most kMaxEdits edits. The rows of
 * furthest-reaching points, one per edit count, are kept in `trace` for the walk back.
 */
class Myers {
 public:
  // The trace is not cleared: run() writes every row cell before start(), from_above() or mark()
  // reads it (a cell of edits e reads only cells of edits e - 1 on the neighbouring diagonals,
  // which the same run wrote).
  explicit Myers(std::vector<int>& trace) : trace_(&trace) {
    constexpr auto kCells = static_cast<std::size_t>(kWidth) * (kMaxEdits + 1);

    if (trace.size() != kCells) trace.assign(kCells, 0);
  }

  /** The number of edits, or -1 when there are more than kMaxEdits. */
  template <typename Equal>
  int run(int n, int m, const Equal& equal) {
    for (int edits = 0; edits <= kMaxEdits; ++edits) {
      for (int diagonal = -edits; diagonal <= edits; diagonal += 2) {
        int x = start(edits, diagonal);
        int y = x - diagonal;

        while (x < n && y < m && equal(x, y)) {
          ++x;
          ++y;
        }

        put(edits, diagonal, x);

        if (x >= n && y >= m) return edits;
      }
    }

    return -1;
  }

  /** Marks what `run` found: `removed` for items of the first list, `added` of the second. */
  void mark(int edits, int n, int m, std::vector<char>& removed, std::vector<char>& added) const {
    int x = n;
    int y = m;

    for (int step = edits; step > 0; --step) {
      const int diagonal = x - y;
      const bool down = from_above(step, diagonal);
      const int previous_diagonal = down ? diagonal + 1 : diagonal - 1;
      const int previous_x = at(step - 1, previous_diagonal);
      const int previous_y = previous_x - previous_diagonal;

      if (down) {
        nth(added, static_cast<std::size_t>(previous_y)) = 1;
      } else {
        nth(removed, static_cast<std::size_t>(previous_x)) = 1;
      }

      x = previous_x;
      y = previous_y;
    }
  }

 private:
  static std::size_t slot(int edits, int diagonal) {
    const auto row = static_cast<std::size_t>(edits);

    return (row * static_cast<std::size_t>(kWidth)) + static_cast<std::size_t>(diagonal + kOffset);
  }

  int at(int edits, int diagonal) const { return nth(*trace_, slot(edits, diagonal)); }

  void put(int edits, int diagonal, int x) { nth(*trace_, slot(edits, diagonal)) = x; }

  /** Whether the point on `diagonal` after `edits` edits was reached from the diagonal above. */
  bool from_above(int edits, int diagonal) const {
    if (diagonal == -edits) return true;

    return diagonal != edits && at(edits - 1, diagonal - 1) < at(edits - 1, diagonal + 1);
  }

  int start(int edits, int diagonal) const {
    if (edits == 0) return 0;

    return from_above(edits, diagonal) ? at(edits - 1, diagonal + 1)
                                       : at(edits - 1, diagonal - 1) + 1;
  }

  static constexpr int kOffset = kMaxEdits + 1;
  static constexpr int kWidth = (2 * kMaxEdits) + 3;

  std::vector<int>* trace_;
};

}  // namespace

namespace {

/** What the two draw orders have in common at their start and at their end. */
struct Trim {
  std::size_t head = 0;
  std::size_t tail = 0;
};

Trim common_ends(const gpu::Scene& previous, const Order& before, const gpu::Scene& scene,
                 const Order& after) {
  const std::size_t both = std::min(before.size(), after.size());
  Trim trim;

  while (trim.head < both &&
         same_item(previous, nth(before, trim.head), scene, nth(after, trim.head))) {
    ++trim.head;
  }

  while (trim.tail < both - trim.head &&
         same_item(previous, nth(before, before.size() - 1 - trim.tail), scene,
                   nth(after, after.size() - 1 - trim.tail))) {
    ++trim.tail;
  }

  return trim;
}

/** Adds the items of a middle (it starts at `head` in `order`) that are marked. */
void add_marked(Bounds& into, const gpu::Scene& scene, const Order& order, std::size_t head,
                const std::vector<char>& marked) {
  for (std::size_t at = 0; at < marked.size(); ++at) {
    if (nth(marked, at) != 0) add_item(into, scene, nth(order, head + at));
  }
}

/** The middles of a pair longer than this are taken whole: the exact script is not worth it. */
constexpr std::size_t kExactLimit = 8192;

std::uint32_t covered(const std::vector<DirtyRun>& runs) {
  std::uint32_t total = 0;

  for (const DirtyRun& run : runs) total += run.count;

  return total;
}

std::uint32_t item_count(const gpu::Scene& scene) {
  return static_cast<std::uint32_t>(scene.rects.size() + scene.glyphs.size());
}

}  // namespace

/** The scratch of the incremental path, kept between frames. */
struct DamageTracker::Incremental {
  DirtyRuns dirty;
  std::vector<DirtyRun> before;
  std::vector<DirtyRun> after;
};

DamageTracker::DamageTracker() : inc_(std::make_unique<Incremental>()) {}

DamageTracker::~DamageTracker() = default;

PixelRect DamageTracker::compare_full(const PaintFrame* previous_frame, const PaintFrame& current) {
  info_.full = true;
  const gpu::Scene& scene = current.order;

  if (previous_frame == nullptr || scene.viewport != previous_frame->order.viewport ||
      !same_bytes(scene.clear, previous_frame->order.clear)) {
    info_.whole = true;

    return whole(scene.viewport);
  }

  const gpu::Scene& previous = previous_frame->order;

  draw_order(previous, before_);
  draw_order(scene, after_);
  info_.compared = static_cast<std::uint32_t>(before_.size() + after_.size());
  const auto [head, tail] = common_ends(previous, before_, scene, after_);
  const std::size_t gone = before_.size() - head - tail;
  const std::size_t came = after_.size() - head - tail;

  if (gone == 0 && came == 0) return {};
  removed_.assign(gone, 1);
  added_.assign(came, 1);

  // Items in both middles that keep their order are the same pixels; everything else changed.
  if (gone + came <= kExactLimit) keep_order(previous, scene, head, gone, came);

  Bounds bounds;

  add_marked(bounds, previous, before_, head, removed_);
  add_marked(bounds, scene, after_, head, added_);

  return to_pixels(bounds, scene.viewport);
}

void DamageTracker::note_changes(const gpu::Scene& previous, const gpu::Scene& scene,
                                 std::uint32_t first) {
  if (before_.size() != after_.size()) {
    same_shape_ = false;

    return;
  }

  for (std::uint32_t at = 0; at < before_.size(); ++at) {
    const DrawRef was = nth(before_, at);
    const DrawRef is = nth(after_, at);

    if (same_item(previous, was, scene, is)) continue;

    if (was.glyph != is.glyph) {
      same_shape_ = false;

      return;
    }

    changed_.push_back(first + at);
  }
}

void DamageTracker::add_pair(Bounds& into, const gpu::Scene& previous, const gpu::Scene& scene,
                             std::uint32_t first) {
  if (same_shape_) note_changes(previous, scene, first);
  info_.compared += static_cast<std::uint32_t>(before_.size() + after_.size());
  const auto [head, tail] = common_ends(previous, before_, scene, after_);
  const std::size_t gone = before_.size() - head - tail;
  const std::size_t came = after_.size() - head - tail;

  if (gone == 0 && came == 0) return;
  removed_.assign(gone, 1);
  added_.assign(came, 1);

  if (gone > 0 && came > 0 && gone + came > 2 && gone + came <= kExactLimit) {
    keep_order(previous, scene, head, gone, came);
  }

  add_marked(into, previous, before_, head, removed_);
  add_marked(into, scene, after_, head, added_);
}

namespace {

/** Which of the next two dirty runs to take: both when they sit in the same gap, else the one
 * whose gap comes first. */
enum class Side : std::uint8_t { kBoth, kBefore, kAfter };

Side next_side(const std::vector<DirtyRun>& before, std::size_t i,
               const std::vector<DirtyRun>& after, std::size_t j) {
  if (i >= before.size()) return Side::kAfter;

  if (j >= after.size()) return Side::kBefore;
  const std::uint32_t was = nth(before, i).clean_before;
  const std::uint32_t is = nth(after, j).clean_before;

  if (was == is) return Side::kBoth;

  return was < is ? Side::kBefore : Side::kAfter;
}

/** Whether the dirty runs are few enough for the pairs to pay: past half of a frame they cost as
 * much as the whole and tell less. A scene with no runs cannot be walked by position. */
bool worth_pairing(const gpu::Scene& previous, const std::vector<DirtyRun>& before,
                   const gpu::Scene& scene, const std::vector<DirtyRun>& after) {
  if (2 * covered(before) > item_count(previous) || 2 * covered(after) > item_count(scene)) {
    return false;
  }

  return (!scene.runs.empty() || item_count(scene) == 0) &&
         (!previous.runs.empty() || item_count(previous) == 0);
}

}  // namespace

PixelRect DamageTracker::compare(const PaintFrame* previous_frame, const PaintFrame& current,
                                 const Tree& tree) {
  info_ = {};
  same_shape_ = false;
  changed_.clear();

  if (previous_frame == nullptr || !marks_cover(tree, *previous_frame, current)) {
    return compare_full(previous_frame, current);
  }

  Incremental& inc = *inc_;

  info_.marked = static_cast<std::uint32_t>(tree.paint_marked().size());
  inc.dirty.collect(tree, *previous_frame, current);
  inc.dirty.runs_of(*previous_frame, inc.before);
  inc.dirty.runs_of(current, inc.after);
  info_.runs = static_cast<std::uint32_t>(inc.before.size() + inc.after.size());

  if (!worth_pairing(previous_frame->order, inc.before, current.order, inc.after)) {
    return compare_full(previous_frame, current);
  }

  return compare_pairs(previous_frame->order, current.order);
}

PixelRect DamageTracker::compare_pairs(const gpu::Scene& previous, const gpu::Scene& scene) {
  Incremental& inc = *inc_;
  Bounds bounds;
  std::size_t i = 0;
  std::size_t j = 0;

  same_shape_ = true;

  // Runs with the same number of unmarked instances before them sit in the same gap. A run with
  // no partner was added or removed whole.
  while (i < inc.before.size() || j < inc.after.size()) {
    const Side side = next_side(inc.before, i, inc.after, j);

    before_.clear();
    after_.clear();

    const std::uint32_t first = j < inc.after.size() ? nth(inc.after, j).first : 0;

    if (side != Side::kAfter) dirty_items(previous, nth(inc.before, i++), before_);

    if (side != Side::kBefore) dirty_items(scene, nth(inc.after, j++), after_);

    add_pair(bounds, previous, scene, first);
  }

  return to_pixels(bounds, scene.viewport);
}

void DamageTracker::keep_order(const gpu::Scene& previous, const gpu::Scene& scene,
                               std::size_t head, std::size_t gone, std::size_t came) {
  Myers myers(trace_);

  const auto equal = [&](int x, int y) {
    return same_item(previous, nth(before_, head + static_cast<std::size_t>(x)), scene,
                     nth(after_, head + static_cast<std::size_t>(y)));
  };

  const int edits = myers.run(static_cast<int>(gone), static_cast<int>(came), equal);

  if (edits < 0) return;
  removed_.assign(gone, 0);
  added_.assign(came, 0);
  myers.mark(edits, static_cast<int>(gone), static_cast<int>(came), removed_, added_);
}

}  // namespace scx::tree
