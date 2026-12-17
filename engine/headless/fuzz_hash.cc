#include "fuzz_hash.h"

#include <bit>

#include "scx/core/nth.h"
#include "scx/tree/schema.h"

namespace scx::fuzz {

namespace {

void add_props(Fnv64& hash, const tree::PropStore& props) {
  for (const tree::PropInfo& info : tree::kPropInfos) {
    if (!props.has(info.id)) continue;
    hash.add(static_cast<std::uint32_t>(info.id));

    if (info.kind == tree::PropKind::kStr) {
      const std::string* text = props.str(info.id);

      hash.add_bytes(text != nullptr ? std::string_view(*text) : std::string_view());
    } else {
      hash.add(props.bits(info.id));
    }
  }
}

void add_node(Fnv64& hash, const tree::Node& node) {
  hash.add(1U | (node.is_text_node ? 2U : 0U) | (static_cast<std::uint32_t>(node.type) << 2U) |
           (node.transformed ? 0x100U : 0U) | (node.clips ? 0x200U : 0U));
  hash.add(node.parent);
  hash.add(static_cast<std::uint32_t>(node.children.size()));

  for (const std::uint32_t child : node.children) hash.add(child);
  hash.add(node.listen_mask);
  hash.add_bytes(node.text);
  add_props(hash, node.props);

  for (const tree::LiveBinding& binding : node.bindings) {
    hash.add(static_cast<std::uint32_t>(binding.prop));
    hash.add(binding.slot);
    hash.add(std::bit_cast<std::uint32_t>(binding.scale));
    hash.add(std::bit_cast<std::uint32_t>(binding.offset));
  }
}

void add_layout(Fnv64& hash, const tree::Tree& tree, const tree::Node& node) {
  hash.add(std::bit_cast<std::uint32_t>(node.rect.x));
  hash.add(std::bit_cast<std::uint32_t>(node.rect.y));
  hash.add(std::bit_cast<std::uint32_t>(node.rect.width));
  hash.add(std::bit_cast<std::uint32_t>(node.rect.height));
  hash.add(node.layout_dirty ? 1U : 0U);
  hash.add(tree.layout_pending() ? 1U : 0U);
}

}  // namespace

std::uint64_t tree_hash(const tree::Tree& tree, bool with_layout) {
  Fnv64 hash;

  hash.add(tree.frame_seq());
  hash.add(tree.node_count());

  // A rolled-back batch may leave empty slots at the end of the slot table (a CREATE that grew it);
  // they hold nothing a writer can see, so an empty slot only counts once it has a generation.
  for (std::uint32_t index = 1; index < tree.slot_count(); ++index) {
    const tree::NodeId id = tree.id_of(index);
    const tree::Node* node = tree.node(index);

    if (node == nullptr && tree::id_generation(id) == 0) continue;
    hash.add(id);

    if (node == nullptr) continue;
    add_node(hash, *node);

    if (with_layout) add_layout(hash, tree, *node);
  }

  if (with_layout) {
    hash.add(static_cast<std::uint32_t>(tree.dirty().size()));
    hash.add(static_cast<std::uint32_t>(tree.freed().size()));
  }

  return hash.value();
}

std::string hex16(std::uint64_t value) {
  constexpr std::string_view kDigits = "0123456789abcdef";
  std::string out(16, '0');

  for (std::size_t at = 0; at < 16; ++at) {
    nth(out, 15 - at) = nth(kDigits, static_cast<std::size_t>((value >> (at * 4U)) & 0xFU));
  }

  return out;
}

}  // namespace scx::fuzz
