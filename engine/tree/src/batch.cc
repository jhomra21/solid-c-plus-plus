#include "scx/tree/batch.h"

#include <algorithm>
#include <cmath>
#include <format>
#include <limits>

#include "bounds.h"
#include "draw_items.h"
#include "scx/core/nth.h"

namespace scx::tree {

namespace {

/** The side of a grid cell in device pixels: about a button. */
constexpr float kCell = 32.0F;
constexpr std::uint32_t kNone = std::numeric_limits<std::uint32_t>::max();

std::uint32_t cell_count(float side) {
  return std::max<std::uint32_t>(1, static_cast<std::uint32_t>(std::ceil(side / kCell)));
}

std::uint32_t cell_at(float at, std::uint32_t count) {
  const float cell = std::floor(at / kCell);

  return static_cast<std::uint32_t>(std::clamp(cell, 0.0F, static_cast<float>(count - 1)));
}

}  // namespace

void RunBatcher::gather(const gpu::Scene& tree_order) {
  items_.clear();

  for (const gpu::DrawRun& run : tree_order.runs) {
    for (std::uint32_t at = 0; at < run.count; ++at) {
      items_.push_back({.index = run.first + at, .glyph = run.kind == gpu::DrawKind::kGlyphs});
    }
  }

  width_ = static_cast<float>(tree_order.viewport.width);
  height_ = static_cast<float>(tree_order.viewport.height);
  columns_ = cell_count(width_);
  rows_ = cell_count(height_);
  heads_.assign(static_cast<std::size_t>(columns_) * rows_, kNone);
  links_.clear();

  for (Item& item : items_) {
    fit(item, tree_order);
    place(item);
  }
}

void RunBatcher::fit(Item& item, const gpu::Scene& tree_order) {
  const auto width = static_cast<float>(tree_order.viewport.width);
  const auto height = static_cast<float>(tree_order.viewport.height);
  Bounds bounds;

  if (item.glyph) {
    add_instance(bounds, nth(tree_order.glyphs, item.index));
  } else {
    add_instance(bounds, nth(tree_order.rects, item.index));
  }

  // A value that is not a number can reach anywhere: it overlaps everything.
  if (!bounds.valid) bounds.add(0, 0, width, height);

  item.left = std::max(bounds.left, 0.0F);
  item.top = std::max(bounds.top, 0.0F);
  item.right = std::min(bounds.right, width);
  item.bottom = std::min(bounds.bottom, height);

  // Nothing of it is in the window (or nothing is drawn): it overlaps nothing.
  if (bounds.empty || item.right <= item.left || item.bottom <= item.top) item.right = item.left;
}

/** The first layer the item may be in: after every earlier item it overlaps. */
std::uint32_t RunBatcher::floor_layer(const Item& item) const {
  std::uint32_t floor = 0;

  if (item.right <= item.left) return floor;

  for (std::uint32_t row = cell_at(item.top, rows_); row <= cell_at(item.bottom, rows_); ++row) {
    for (std::uint32_t column = cell_at(item.left, columns_);
         column <= cell_at(item.right, columns_); ++column) {
      std::uint32_t link = nth(heads_, (static_cast<std::size_t>(row) * columns_) + column);

      while (link != kNone) {
        const Link& entry = nth(links_, link);
        const Item& other = nth(items_, entry.item);

        const bool overlaps = other.left < item.right && item.left < other.right &&
                              other.top < item.bottom && item.top < other.bottom;

        if (overlaps) floor = std::max(floor, other.layer + (other.glyph == item.glyph ? 0U : 1U));
        link = entry.next;
      }
    }
  }

  return floor;
}

void RunBatcher::place(Item& item) {
  const auto at = static_cast<std::uint32_t>(&item - items_.data());
  std::uint32_t layer = floor_layer(item);

  // Even layers are rects, odd are glyphs.
  if ((layer % 2 == 1) != item.glyph) ++layer;
  item.layer = layer;

  if (item.right > item.left) insert(item, at);
}

void RunBatcher::insert(const Item& item, std::uint32_t at) {
  for (std::uint32_t row = cell_at(item.top, rows_); row <= cell_at(item.bottom, rows_); ++row) {
    for (std::uint32_t column = cell_at(item.left, columns_);
         column <= cell_at(item.right, columns_); ++column) {
      std::uint32_t& head = nth(heads_, (static_cast<std::size_t>(row) * columns_) + column);

      links_.push_back({.item = at, .next = head});
      head = static_cast<std::uint32_t>(links_.size() - 1);
    }
  }
}

namespace {

struct Totals {
  std::uint32_t rects = 0;
  std::uint32_t glyphs = 0;
};

/**
 * Turns the item count of each layer into where the layer starts in its own list (rects and
 * glyphs counted apart), and writes the runs.
 */
Totals plan_runs(std::vector<std::uint32_t>& counts, std::vector<gpu::DrawRun>& runs) {
  Totals totals;
  runs.clear();

  for (std::uint32_t layer = 0; layer < counts.size(); ++layer) {
    const std::uint32_t count = nth(counts, layer);
    const bool glyph = layer % 2 == 1;
    std::uint32_t& total = glyph ? totals.glyphs : totals.rects;
    const gpu::DrawKind kind = glyph ? gpu::DrawKind::kGlyphs : gpu::DrawKind::kRects;

    nth(counts, layer) = total;

    if (count == 0) continue;

    if (!runs.empty() && runs.back().kind == kind) {
      runs.back().count += count;
    } else {
      runs.push_back({.kind = kind, .first = total, .count = count});
    }

    total += count;
  }

  return totals;
}

}  // namespace

void RunBatcher::scatter(const gpu::Scene& tree_order, gpu::Scene& out) {
  std::uint32_t layers = 0;

  for (const Item& item : items_) layers = std::max(layers, item.layer + 1);
  counts_.assign(layers, 0);

  for (const Item& item : items_) ++nth(counts_, item.layer);
  const Totals totals = plan_runs(counts_, out.runs);

  out.rects.resize(totals.rects);
  out.glyphs.resize(totals.glyphs);

  // Stable: items of one layer keep their tree order.
  for (Item& item : items_) {
    item.slot = nth(counts_, item.layer)++;

    if (item.glyph) {
      nth(out.glyphs, item.slot) = nth(tree_order.glyphs, item.index);
    } else {
      nth(out.rects, item.slot) = nth(tree_order.rects, item.index);
    }
  }
}

bool RunBatcher::within(const Item& fresh, const Item& kept) {
  if (fresh.right <= fresh.left) return true;

  return kept.right > kept.left && fresh.left >= kept.left && fresh.top >= kept.top &&
         fresh.right <= kept.right && fresh.bottom <= kept.bottom;
}

bool RunBatcher::patch(const gpu::Scene& tree_order, std::span<const std::uint32_t> changed,
                       gpu::Scene& out) {
  if (static_cast<float>(tree_order.viewport.width) != width_ ||
      static_cast<float>(tree_order.viewport.height) != height_) {
    return false;
  }

  for (const std::uint32_t at : changed) {
    if (at >= items_.size()) return false;
    const Item& kept = nth(items_, at);
    const std::size_t listed = kept.glyph ? tree_order.glyphs.size() : tree_order.rects.size();

    if (kept.index >= listed) return false;
    Item fresh = kept;

    fit(fresh, tree_order);

    if (!within(fresh, kept)) return false;
  }

  for (const std::uint32_t at : changed) {
    const Item& kept = nth(items_, at);

    if (kept.glyph) {
      nth(out.glyphs, kept.slot) = nth(tree_order.glyphs, kept.index);
    } else {
      nth(out.rects, kept.slot) = nth(tree_order.rects, kept.index);
    }
  }

  return true;
}

namespace {

struct Placed {
  std::uint32_t index = 0;
  bool glyph = false;
};

/** What the batcher kept of one instance: where it came from and where it went. */
struct Kept {
  std::uint32_t index = 0;
  std::uint32_t slot = 0;
  bool glyph = false;
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
};

/** The tree-order scene's instances in draw order, or all rects then all glyphs without runs. */
std::vector<Placed> placements(const gpu::Scene& scene) {
  std::vector<Placed> order;

  if (scene.runs.empty()) {
    for (std::uint32_t at = 0; at < scene.rects.size(); ++at) order.push_back({.index = at});

    for (std::uint32_t at = 0; at < scene.glyphs.size(); ++at) {
      order.push_back({.index = at, .glyph = true});
    }

    return order;
  }

  for (const gpu::DrawRun& run : scene.runs) {
    for (std::uint32_t at = 0; at < run.count; ++at) {
      order.push_back({.index = run.first + at, .glyph = run.kind == gpu::DrawKind::kGlyphs});
    }
  }

  return order;
}

/** The checking mode's walk over a batch: see RunBatcher::verify. */
class BatchWalk {
 public:
  BatchWalk(const gpu::Scene& tree_order, const gpu::Scene& out, const std::vector<Kept>& kept)
      : tree_order_(&tree_order),
        out_(&out),
        kept_(&kept),
        order_(placements(tree_order)),
        columns_(cell_count(static_cast<float>(tree_order.viewport.width))),
        rows_(cell_count(static_cast<float>(tree_order.viewport.height))),
        cells_(static_cast<std::size_t>(columns_) * rows_),
        rect_used_(out.rects.size(), 0),
        glyph_used_(out.glyphs.size(), 0) {
    const std::vector<Placed> drawn = placements(out);

    drawn_ = drawn.size();
    rect_at_.assign(out.rects.size(), kNone);
    glyph_at_.assign(out.glyphs.size(), kNone);

    for (std::uint32_t at = 0; at < drawn.size(); ++at) {
      const Placed& put = nth(drawn, at);

      nth(put.glyph ? glyph_at_ : rect_at_, put.index) = at;
    }
  }

  std::string counts() const {
    if (order_.size() == kept_->size() && order_.size() == drawn_ &&
        out_->rects.size() == tree_order_->rects.size() &&
        out_->glyphs.size() == tree_order_->glyphs.size()) {
      return {};
    }

    return std::format("batch check: {} instances in tree order, {} in the batch, {} kept",
                       order_.size(), drawn_, kept_->size());
  }

  /** Whether the instance at draw position `at` is in its slot, once. */
  std::string placed(std::uint32_t at) {
    const Placed& want = nth(order_, at);
    const Kept& kept = nth(*kept_, at);
    const std::size_t slots = want.glyph ? out_->glyphs.size() : out_->rects.size();

    if (kept.index != want.index || kept.glyph != want.glyph || kept.slot >= slots) {
      return std::format("batch check: draw position {} is kept as another instance or slot", at);
    }

    const bool same = holds_instance(want, kept);

    char& used = nth(want.glyph ? glyph_used_ : rect_used_, kept.slot);
    where_.push_back(nth(want.glyph ? glyph_at_ : rect_at_, kept.slot));

    if (same && used == 0) {
      used = 1;

      return {};
    }

    return std::format("batch check: the {} at draw position {} is not in its slot {} of the batch",
                       want.glyph ? "glyph" : "rect", at, kept.slot);
  }

  /** Whether the instance at `at` is drawn after every earlier one it overlaps. */
  std::string ordered(std::uint32_t at) {
    const Kept& item = nth(*kept_, at);
    const std::uint32_t put = nth(where_, at);

    if (item.right <= item.left) return {};

    for (std::uint32_t row = cell_at(item.top, rows_); row <= cell_at(item.bottom, rows_); ++row) {
      for (std::uint32_t column = cell_at(item.left, columns_);
           column <= cell_at(item.right, columns_); ++column) {
        std::vector<std::uint32_t>& cell =
            nth(cells_, (static_cast<std::size_t>(row) * columns_) + column);

        for (const std::uint32_t earlier : cell) {
          if (overlap(nth(*kept_, earlier), item) && nth(where_, earlier) > put) {
            return std::format(
                "batch check: draw positions {} and {} overlap and are drawn in the other order",
                earlier, at);
          }
        }

        cell.push_back(at);
      }
    }

    return {};
  }

 private:
  /** Whether the slot of `kept` in the batch holds the instance `want` of tree order. */
  bool holds_instance(const Placed& want, const Kept& kept) const {
    if (want.glyph) {
      return same_bytes(nth(tree_order_->glyphs, want.index), nth(out_->glyphs, kept.slot));
    }

    return same_bytes(nth(tree_order_->rects, want.index), nth(out_->rects, kept.slot));
  }

  static bool overlap(const Kept& a, const Kept& b) {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  }

  const gpu::Scene* tree_order_;
  const gpu::Scene* out_;
  const std::vector<Kept>* kept_;
  std::vector<Placed> order_;
  std::size_t drawn_ = 0;
  std::uint32_t columns_;
  std::uint32_t rows_;
  std::vector<std::vector<std::uint32_t>> cells_;
  std::vector<char> rect_used_;
  std::vector<char> glyph_used_;
  std::vector<std::uint32_t> rect_at_;
  std::vector<std::uint32_t> glyph_at_;
  std::vector<std::uint32_t> where_;  // draw position in the batch, by tree-order position
};

}  // namespace

std::string RunBatcher::verify(const gpu::Scene& tree_order, const gpu::Scene& out) const {
  std::vector<Kept> kept;

  // The bounds are made again here, from the instances, and not taken from what was kept.
  for (const Item& item : items_) {
    Item fresh = item;

    if (item.index < (item.glyph ? tree_order.glyphs.size() : tree_order.rects.size())) {
      fit(fresh, tree_order);
    }

    const Kept placed{
        .index = item.index,
        .slot = item.slot,
        .glyph = item.glyph,
        .left = fresh.left,
        .top = fresh.top,
        .right = fresh.right,
        .bottom = fresh.bottom,
    };

    kept.push_back(placed);
  }

  BatchWalk walk(tree_order, out, kept);

  if (std::string problem = walk.counts(); !problem.empty()) return problem;

  for (std::uint32_t at = 0; at < kept.size(); ++at) {
    if (std::string problem = walk.placed(at); !problem.empty()) return problem;

    if (std::string problem = walk.ordered(at); !problem.empty()) return problem;
  }

  return {};
}

void RunBatcher::batch(const gpu::Scene& tree_order, gpu::Scene& out) {
  out.viewport = tree_order.viewport;
  out.clear = tree_order.clear;
  gather(tree_order);
  scatter(tree_order, out);
}

}  // namespace scx::tree
