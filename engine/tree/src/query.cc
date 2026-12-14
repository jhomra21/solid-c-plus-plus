#include "scx/tree/query.h"

#include "scx/tree/transform.h"

namespace scx::tree {

namespace {

std::optional<Found> search(const Tree& tree, const LiveSlots& live, std::uint32_t index,
                            const Frame& parent, std::string_view key) {
  const Node& node = *tree.node(index);

  if (node.is_text_node) return std::nullopt;
  const Frame frame = child_frame(parent, node, transform_of(node, live));
  const std::string* own = node.props.str(PropId::kKey);

  if (own != nullptr && *own == key) {
    return Found{
        .index = index,
        .id = tree.id_of(index),
        .window_rect = frame_rect(frame, {.width = node.rect.width, .height = node.rect.height}),
    };
  }

  if (node.type == ElementType::kText) return std::nullopt;

  for (const std::uint32_t child : node.children) {
    if (auto found = search(tree, live, child, frame, key)) return found;
  }

  return std::nullopt;
}

}  // namespace

std::optional<Found> find_by_key(const Tree& tree, const LiveSlots& live, std::string_view key) {
  return search(tree, live, Tree::root_index(), Frame{}, key);
}

}  // namespace scx::tree
