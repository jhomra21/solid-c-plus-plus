#include "damage_check.h"

#include <format>
#include <unordered_map>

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

/** The bytes of an instance with its kind in front: two instances are the same when these are. */
std::string item_key(const gpu::Scene& scene, DrawRef item) {
  std::string key(1, item.glyph ? 'g' : 'r');

  const auto add = [&key](const auto& instance) {
    // SAFETY: instances are trivially copyable and have no padding (static_asserts in instance.h).
    const auto bytes = std::as_bytes(std::span(&instance, 1));

    for (const std::byte value : bytes) key.push_back(static_cast<char>(value));
  };

  if (item.glyph) {
    add(nth(scene.glyphs, item.index));
  } else {
    add(nth(scene.rects, item.index));
  }

  return key;
}

/** How many more times an instance is in the previous frame than in the current one. */
struct Tally {
  std::int64_t balance = 0;
  const gpu::Scene* scene = nullptr;  // a frame that has one of the instances that differ
  DrawRef item;
};

bool inside(const PixelRect& outer, const PixelRect& inner) {
  return inner.empty() || (!outer.empty() && inner.x >= outer.x && inner.y >= outer.y &&
                           inner.x + inner.width <= outer.x + outer.width &&
                           inner.y + inner.height <= outer.y + outer.height);
}

std::string show(const PixelRect& rect) {
  if (rect.empty()) return "empty";

  return std::format("[{},{},{},{}]", rect.x, rect.y, rect.width, rect.height);
}

}  // namespace

std::string DamageCheck::damage(const PaintFrame& previous, const PaintFrame& current,
                                const PixelRect& got) {
  full_rect_ = full_.compare_full(&previous, current);

  if (got.empty() != full_rect_.empty()) {
    return std::format("damage check: the incremental damage is {} but the full compare gives {}",
                       show(got), show(full_rect_));
  }

  std::unordered_map<std::string, Tally> tally;
  draw_order(previous.order, before_);
  draw_order(current.order, after_);

  for (const DrawRef item : before_) {
    Tally& one = tally[item_key(previous.order, item)];

    ++one.balance;
    one.scene = &previous.order;
    one.item = item;
  }

  for (const DrawRef item : after_) {
    Tally& one = tally[item_key(current.order, item)];

    if (--one.balance < 0) {
      one.scene = &current.order;
      one.item = item;
    }
  }

  for (const auto& [key, one] : tally) {
    if (one.balance == 0) continue;
    Bounds bounds;

    add_item(bounds, *one.scene, one.item);
    const PixelRect where = to_pixels(bounds, current.order.viewport);

    if (!inside(got, where)) {
      return std::format(
          "damage check: an instance that is in only one of the two frames covers {} but the "
          "incremental damage is {} (the full compare gives {})",
          show(where), show(got), show(full_rect_));
    }
  }

  return {};
}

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
