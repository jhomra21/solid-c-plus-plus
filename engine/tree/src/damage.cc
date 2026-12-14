#include "scx/tree/damage.h"

#include <algorithm>
#include <cmath>
#include <span>

#include "bounds.h"
#include "scx/core/nth.h"

namespace scx::tree {

namespace {

/** The most edits the exact diff looks for before it settles for one window around all of them. */
constexpr int kMaxEdits = 64;

PixelRect to_pixels(const Bounds& bounds, PixelSize viewport) {
  if (!bounds.valid) return whole(viewport);

  if (bounds.empty) return {};
  const auto limit_x = static_cast<float>(viewport.width);
  const auto limit_y = static_cast<float>(viewport.height);
  const float left = std::clamp(std::floor(bounds.left), 0.0F, limit_x);
  const float top = std::clamp(std::floor(bounds.top), 0.0F, limit_y);
  const float right = std::clamp(std::ceil(bounds.right), 0.0F, limit_x);
  const float bottom = std::clamp(std::ceil(bounds.bottom), 0.0F, limit_y);

  if (right <= left || bottom <= top) return {};

  return {
      .x = static_cast<std::int32_t>(left),
      .y = static_cast<std::int32_t>(top),
      .width = static_cast<std::int32_t>(right - left),
      .height = static_cast<std::int32_t>(bottom - top),
  };
}

/** The same instance, bit for bit. Padding-free trivially copyable structs (instance.h). */
template <typename Instance>
bool same_bytes(const Instance& a, const Instance& b) {
  // SAFETY: both are trivially copyable and have no padding (static_asserts in instance.h).
  const auto left = std::as_bytes(std::span(&a, 1));
  const auto right = std::as_bytes(std::span(&b, 1));

  return std::equal(left.begin(), left.end(), right.begin());
}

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

using Order = std::vector<DrawRef>;

/** The instances in draw order: the runs when there are some, else all rects and then all glyphs.
 */
void draw_order(const gpu::Scene& scene, Order& out) {
  out.clear();

  if (scene.runs.empty()) {
    for (std::uint32_t at = 0; at < scene.rects.size(); ++at) out.push_back({.index = at});

    for (std::uint32_t at = 0; at < scene.glyphs.size(); ++at) {
      out.push_back({.index = at, .glyph = true});
    }

    return;
  }

  for (const gpu::DrawRun& run : scene.runs) {
    for (std::uint32_t at = 0; at < run.count; ++at) {
      out.push_back({.index = run.first + at, .glyph = run.kind == gpu::DrawKind::kGlyphs});
    }
  }
}

bool same_item(const gpu::Scene& a, DrawRef x, const gpu::Scene& b, DrawRef y) {
  if (x.glyph != y.glyph) return false;

  if (x.glyph) return same_bytes(nth(a.glyphs, x.index), nth(b.glyphs, y.index));

  return same_bytes(nth(a.rects, x.index), nth(b.rects, y.index));
}

void add_item(Bounds& into, const gpu::Scene& scene, DrawRef item) {
  if (item.glyph) {
    add_instance(into, nth(scene.glyphs, item.index));
  } else {
    add_instance(into, nth(scene.rects, item.index));
  }
}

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

}  // namespace

PixelRect DamageTracker::compare(const PaintFrame* previous_frame, const PaintFrame& current) {
  const gpu::Scene& scene = current.order;

  if (previous_frame == nullptr || scene.viewport != previous_frame->order.viewport ||
      !same_bytes(scene.clear, previous_frame->order.clear)) {
    return whole(scene.viewport);
  }

  const gpu::Scene& previous = previous_frame->order;

  draw_order(previous, before_);
  draw_order(scene, after_);
  const auto [head, tail] = common_ends(previous, before_, scene, after_);
  const std::size_t gone = before_.size() - head - tail;
  const std::size_t came = after_.size() - head - tail;

  if (gone == 0 && came == 0) return {};
  removed_.assign(gone, 1);
  added_.assign(came, 1);

  // Items in both middles that keep their order are the same pixels; everything else changed. The
  // exact script is only worth it for a small middle: a long one is taken whole.
  constexpr std::size_t kExactLimit = 8192;

  if (gone + came <= kExactLimit) keep_order(previous, scene, head, gone, came);

  Bounds bounds;

  add_marked(bounds, previous, before_, head, removed_);
  add_marked(bounds, scene, after_, head, added_);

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
