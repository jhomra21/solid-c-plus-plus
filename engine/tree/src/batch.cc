#include "scx/tree/batch.h"

#include <algorithm>
#include <cmath>
#include <limits>

#include "bounds.h"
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
    Bounds bounds;

    if (item.glyph) {
      add_instance(bounds, nth(tree_order.glyphs, item.index));
    } else {
      add_instance(bounds, nth(tree_order.rects, item.index));
    }

    // A value that is not a number can reach anywhere: it overlaps everything.
    if (!bounds.valid) bounds.add(0, 0, width_, height_);

    item.left = std::max(bounds.left, 0.0F);
    item.top = std::max(bounds.top, 0.0F);
    item.right = std::min(bounds.right, width_);
    item.bottom = std::min(bounds.bottom, height_);

    // Nothing of it is in the window (or nothing is drawn): it overlaps nothing.
    if (bounds.empty || item.right <= item.left || item.bottom <= item.top) {
      item.right = item.left;
    }

    place(item);
  }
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
  for (const Item& item : items_) {
    const std::uint32_t slot = nth(counts_, item.layer)++;

    if (item.glyph) {
      nth(out.glyphs, slot) = nth(tree_order.glyphs, item.index);
    } else {
      nth(out.rects, slot) = nth(tree_order.rects, item.index);
    }
  }
}

void RunBatcher::batch(const gpu::Scene& tree_order, gpu::Scene& out) {
  out.viewport = tree_order.viewport;
  out.clear = tree_order.clear;
  gather(tree_order);
  scatter(tree_order, out);
}

}  // namespace scx::tree
