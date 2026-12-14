#include "dirty_runs.h"

#include <algorithm>

#include "draw_items.h"
#include "paint_props.h"
#include "scx/core/nth.h"

namespace scx::tree {

namespace {

/** A bound node's props may be live every frame; one on a prop descendants inherit marks them too.
 */
PaintMark live_mark(const Tree& tree, std::uint32_t slot) {
  const Node* node = tree.node(slot);

  if (node == nullptr) return PaintMark::kSubtree;

  const bool inherited = std::ranges::any_of(
      node->bindings, [](const LiveBinding& bound) { return paint_inherits(bound.prop); });

  return inherited ? PaintMark::kSubtree : PaintMark::kSelf;
}

}  // namespace

bool marks_cover(const Tree& tree, const PaintFrame& previous, const PaintFrame& current) {
  const gpu::Scene& before = previous.order;
  const gpu::Scene& after = current.order;

  return !tree.paint_all() && !current.atlas_reset && before.viewport == after.viewport &&
         same_bytes(before.clear, after.clear) && previous.scale == current.scale &&
         previous.cull == current.cull;
}

DirtyRuns::DirtyRuns() {
  marked_.reserve(2 * static_cast<std::size_t>(kMaxPaintMarks));
  raw_.reserve(2 * static_cast<std::size_t>(kMaxPaintMarks));
}

void DirtyRuns::add_live(const Tree& tree, const PaintFrame& frame) {
  for (const std::uint32_t slot : frame.live)
    marked_.push_back({.slot = slot, .kind = live_mark(tree, slot)});
}

void DirtyRuns::collect(const Tree& tree, const PaintFrame& previous, const PaintFrame& current) {
  marked_.clear();

  for (const std::uint32_t slot : tree.paint_marked()) {
    marked_.push_back({.slot = slot, .kind = tree.paint_mark(slot)});
  }

  add_live(tree, previous);
  add_live(tree, current);
}

void DirtyRuns::runs_of(const PaintFrame& frame, std::vector<DirtyRun>& out) {
  raw_.clear();
  out.clear();

  for (const Marked& marked : marked_) {
    if (marked.slot >= frame.spans.size()) continue;
    const NodeSpan& span = nth(frame.spans, marked.slot);
    const std::uint32_t first = span.rect_first + span.glyph_first;

    const std::uint32_t end =
        marked.kind == PaintMark::kSubtree ? span.rect_end + span.glyph_end : first + span.own;

    if (end > first)
      raw_.push_back({.first = first, .count = end - first, .run_first = span.run_first});
  }

  std::ranges::sort(raw_, {}, &DirtyRun::first);
  std::uint32_t dirty_before = 0;

  for (const DirtyRun& run : raw_) {
    if (!out.empty() && run.first <= out.back().first + out.back().count) {
      DirtyRun& last = out.back();
      const std::uint32_t end = std::max(last.first + last.count, run.first + run.count);

      dirty_before += end - (last.first + last.count);
      last.count = end - last.first;

      continue;
    }

    const DirtyRun separate{
        .first = run.first,
        .count = run.count,
        .clean_before = run.first - dirty_before,
        .run_first = run.run_first,
    };

    out.push_back(separate);
    dirty_before += run.count;
  }
}

}  // namespace scx::tree
