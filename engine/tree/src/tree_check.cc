// Tree::check_invariants: the structural checks the fuzzer runs after every applied batch.
#include <format>
#include <string_view>
#include <vector>

#include "scx/core/nth.h"
#include "scx/tree/tree.h"

namespace scx::tree {

namespace {

std::string_view check_root(const Tree& tree) {
  const Node* root = tree.node(Tree::root_index());

  if (root == nullptr) return "the root is gone";

  if (root->parent != 0 || root->is_text_node) return "the root has a parent or is a text node";

  return {};
}

std::string check_child(const Tree& tree, std::uint32_t index, std::uint32_t child) {
  const Node* kid = tree.node(child);

  if (kid == nullptr)
    return std::format("slot {} lists child {}, which is not alive", index, child);

  if (kid->parent != index) {
    return std::format("slot {} lists child {} whose parent is {}", index, child, kid->parent);
  }

  if (child == Tree::root_index()) return std::format("slot {} lists the root as a child", index);

  return {};
}

std::string check_text_node(const Tree& tree, std::uint32_t index, const Node& node) {
  if (!node.is_text_node) return {};

  if (!node.children.empty()) return std::format("text node {} has children", index);
  const Node* holder = node.parent != 0 ? tree.node(node.parent) : nullptr;

  if (node.parent != 0 && (holder == nullptr || holder->type != ElementType::kText)) {
    return std::format("text node {} sits in something that is not a text element", index);
  }

  return {};
}

/** The shape rules: a text node is a leaf inside a text element, a text element holds only text
 * nodes, and a text_input holds nothing. */
std::string check_shape(const Tree& tree, std::uint32_t index, const Node& node) {
  if (std::string bad = check_text_node(tree, index, node); !bad.empty()) return bad;

  if (!node.is_text_node && node.type == ElementType::kTextInput && !node.children.empty()) {
    return std::format("slot {} is a text_input with children", index);
  }

  const bool text_element = !node.is_text_node && node.type == ElementType::kText;

  for (const std::uint32_t child : node.children) {
    const Node* kid = tree.node(child);

    if (kid != nullptr && kid->is_text_node != text_element) {
      return std::format("slot {} holds child {} of the wrong kind", index, child);
    }
  }

  return {};
}

/** Counts how often each slot is listed as a child; a node must be listed once when it has a
 * parent, else never. */
std::string check_links(const Tree& tree, std::uint32_t& live) {
  std::vector<std::uint32_t> listed(tree.slot_count(), 0);

  for (std::uint32_t index = 1; index < tree.slot_count(); ++index) {
    const Node* node = tree.node(index);

    if (node == nullptr) continue;
    ++live;

    for (const std::uint32_t child : node->children) {
      if (std::string bad = check_child(tree, index, child); !bad.empty()) return bad;
      ++nth(listed, child);
    }

    if (std::string bad = check_shape(tree, index, *node); !bad.empty()) return bad;
  }

  for (std::uint32_t index = 1; index < tree.slot_count(); ++index) {
    const Node* node = tree.node(index);

    if (node != nullptr && nth(listed, index) != (node->parent != 0 ? 1U : 0U)) {
      return std::format("slot {} is listed {} times and has parent {}", index, nth(listed, index),
                         node->parent);
    }
  }

  return {};
}

bool alive(const Tree& tree, std::uint32_t at) { return at != 0 && tree.node(at) != nullptr; }

/** Walks up from `start`, marking the path 1 until it meets a slot already marked or ends; returns
 * where it stopped. */
std::uint32_t climb(const Tree& tree, std::vector<std::uint8_t>& state, std::uint32_t start) {
  std::uint32_t at = start;

  while (alive(tree, at) && nth(state, at) == 0) {
    nth(state, at) = 1;
    at = tree.node(at)->parent;
  }

  return at;
}

/** Walks up from every slot once: 0 not seen, 1 on the current path, 2 known to end at a root. */
std::string check_cycles(const Tree& tree) {
  std::vector<std::uint8_t> state(tree.slot_count(), 0);

  for (std::uint32_t start = 1; start < tree.slot_count(); ++start) {
    const std::uint32_t at = climb(tree, state, start);

    if (alive(tree, at) && nth(state, at) == 1)
      return std::format("slot {} is its own ancestor", at);

    for (std::uint32_t walk = start; alive(tree, walk) && nth(state, walk) == 1;
         walk = tree.node(walk)->parent) {
      nth(state, walk) = 2;
    }
  }

  return {};
}

std::string check_dirty(const Tree& tree) {
  std::vector<std::uint8_t> listed(tree.slot_count(), 0);

  for (const std::uint32_t index : tree.dirty()) {
    if (index >= tree.slot_count()) return std::format("the dirty list names slot {}", index);
    nth(listed, index) = 1;
  }

  for (const std::uint32_t index : tree.freed()) {
    if (index >= tree.slot_count()) return std::format("the freed list names slot {}", index);
  }

  for (std::uint32_t index = 1; index < tree.slot_count(); ++index) {
    const Node* node = tree.node(index);

    if (node != nullptr && node->layout_dirty && nth(listed, index) == 0) {
      return std::format("slot {} needs layout but is not in the dirty list", index);
    }
  }

  return {};
}

}  // namespace

std::string Tree::check_invariants() const {
  if (const std::string_view bad = check_root(*this); !bad.empty()) return std::string(bad);
  std::uint32_t live = 0;

  if (std::string bad = check_links(*this, live); !bad.empty()) return bad;

  if (live != node_count()) {
    return std::format("{} slots hold a node but the live count is {}", live, node_count());
  }

  if (std::string bad = check_cycles(*this); !bad.empty()) return bad;

  return check_dirty(*this);
}

}  // namespace scx::tree
