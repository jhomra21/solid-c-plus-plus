#include "damage_check.h"

#include <format>

#include "scx/core/nth.h"

namespace scx::tree {

namespace {

/** The deepest node of \`frame\` whose subtree holds the draw position, as words for a message. */
std::string owner_of(const Tree& tree, const PaintFrame& frame, std::uint32_t position) {
  std::uint32_t owner = 0;
  std::uint32_t narrowest = 0;

  for (std::uint32_t slot = 0; slot < frame.spans.size(); ++slot) {
    const NodeSpan& span = nth(frame.spans, slot);
    const std::uint32_t first = span.rect_first + span.glyph_first;
    const std::uint32_t end = span.rect_end + span.glyph_end;

    if (position < first || position >= end) continue;

    if (owner == 0 || end - first < narrowest) {
      owner = slot;
      narrowest = end - first;
    }
  }

  const Node* node = tree.node(owner);

  if (owner == 0 || node == nullptr) return "no node (it is gone from the tree)";
  const std::string* key = node->props.str(PropId::kKey);

  return std::format("node slot {} key \"{}\"", owner, key != nullptr ? *key : std::string());
}

/** Moves \`position\` past the dirty runs that start at or before it. */
void skip_dirty(const std::vector<DirtyRun>& runs, std::size_t& next, std::size_t& position) {
  while (next < runs.size() && nth(runs, next).first <= position) {
    position = std::max<std::size_t>(position, nth(runs, next).first + nth(runs, next).count);
    ++next;
  }
}

}  // namespace

std::string DamageCheck::unmarked(const Tree& tree, const PaintFrame& previous,
                                  const PaintFrame& current) {
  if (!marks_cover(tree, previous, current)) return {};

  dirty_.collect(tree, previous, current);
  dirty_.runs_of(previous, before_runs_);
  dirty_.runs_of(current, after_runs_);
  draw_order(previous.order, before_);
  draw_order(current.order, after_);

  std::size_t at_before = 0;
  std::size_t at_after = 0;
  std::size_t next_before = 0;
  std::size_t next_after = 0;

  while (true) {
    skip_dirty(before_runs_, next_before, at_before);
    skip_dirty(after_runs_, next_after, at_after);

    const bool before_done = at_before >= before_.size();
    const bool after_done = at_after >= after_.size();

    if (before_done && after_done) return {};

    if (before_done != after_done) {
      return std::format(
          "damage check: the frames differ in how many instances lie outside the marked ranges "
          "(previous frame stopped at {} of {}, this one at {} of {}); near {}",
          at_before, before_.size(), at_after, after_.size(),
          owner_of(tree, current,
                   static_cast<std::uint32_t>(std::min(at_after, after_.size() - 1))));
    }

    if (!same_item(previous.order, nth(before_, at_before), current.order, nth(after_, at_after))) {
      return std::format(
          "damage check: an instance outside the marked ranges changed (draw position {} before, "
          "{} now), in {}; a mutation did not mark it",
          at_before, at_after, owner_of(tree, current, static_cast<std::uint32_t>(at_after)));
    }

    ++at_before;
    ++at_after;
  }
}

}  // namespace scx::tree
