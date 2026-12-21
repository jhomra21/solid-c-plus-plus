#include "scx/tree/hit_test.h"

#include <cmath>
#include <ranges>

#include "scx/core/planted.h"
#include "scx/tree/transform.h"

namespace scx::tree {

namespace {

class Hitter {
 public:
  Hitter(const Tree* tree, const LiveSlots* live, float x, float y)
      : tree_(tree), live_(live), x_(x), y_(y) {}

  std::optional<std::uint32_t> visit(std::uint32_t index, const Frame& parent) const {
    const Node& node = *tree_->node(index);
    const NodeTransform own = transform_of(node, *live_);

    if (own.scale_x == 0.0F || own.scale_y == 0.0F) return std::nullopt;

    const Frame frame = child_frame(parent, node, own);

    const bool inside =
        contains(frame_rect(frame, {.width = node.rect.width, .height = node.rect.height}));

    // The box is the clip, so a point outside it is outside everything the node draws below.
    if (node.clips && !inside) return std::nullopt;

    if (node.type != ElementType::kText) {
      for (const std::uint32_t child : std::views::reverse(node.children)) {
        if (const auto hit = visit(child, frame)) return hit;
      }
    }

    if (inside && index != Tree::root_index()) return index;

    return std::nullopt;
  }

 private:
  bool contains(const Rect& box) const {
    // A planted bug (tear T2): the right edge belongs to the box.
    const bool right = planted::active(planted::kHitRightEdgeInclusive) ? x_ <= box.x + box.width
                                                                        : x_ < box.x + box.width;

    return box.x <= x_ && right && box.y <= y_ && y_ < box.y + box.height;
  }

  const Tree* tree_;
  const LiveSlots* live_;
  float x_;
  float y_;
};

}  // namespace

std::optional<HitResult> hit_test(const Tree& tree, const LiveSlots& live, float x, float y) {
  if (!std::isfinite(x) || !std::isfinite(y)) return std::nullopt;
  const auto index = Hitter(&tree, &live, x, y).visit(Tree::root_index(), Frame{});

  if (!index) return std::nullopt;

  return HitResult{.index = *index, .id = tree.id_of(*index)};
}

}  // namespace scx::tree
