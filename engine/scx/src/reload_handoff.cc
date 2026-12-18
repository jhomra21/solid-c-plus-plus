#include "scx/reload_handoff.h"

#include <algorithm>
#include <ranges>
#include <utility>

#include "scx/tree/schema.h"

namespace scx {

namespace {

std::string escape_key(std::string_view key) {
  std::string out;

  bool first = true;

  for (const char letter : key) {
    const bool leading = std::exchange(first, false);

    if (letter == '/') {
      out += "%2F";
    } else if (letter == '%') {
      out += "%25";
    } else if (letter == '#' && leading) {
      out += "%23";
    } else {
      out += letter;
    }
  }

  return out;
}

/** The segment a child has under its parent: its escaped key, else #position. */
std::string segment_of(const tree::Node& child, std::size_t position) {
  const std::string* key = child.props.str(tree::PropId::kKey);

  if (key != nullptr && !key->empty()) return escape_key(*key);

  return "#" + std::to_string(position);
}

std::vector<std::string_view> split(std::string_view path) {
  std::vector<std::string_view> parts;

  while (!path.empty()) {
    const std::size_t cut = path.find('/');

    parts.push_back(path.substr(0, cut));
    path = cut == std::string_view::npos ? std::string_view() : path.substr(cut + 1);
  }

  return parts;
}

class EmptyHandoff final : public ReloadHandoff {
 public:
  std::vector<HandoffEntry> save(const tree::Document& /*old_document*/) override { return {}; }

  std::size_t restore(tree::Document& /*new_document*/,
                      std::span<const HandoffEntry> /*entries*/) override {
    return 0;
  }
};

class ProbeHandoff final : public ReloadHandoff {
 public:
  std::vector<HandoffEntry> save(const tree::Document& old_document) override {
    const tree::Tree& tree = old_document.tree();
    std::vector<HandoffEntry> entries;

    for (std::uint32_t index = tree::Tree::root_index(); index < tree.slot_count(); ++index) {
      const tree::Node* node = tree.node(index);
      const std::string* key = node != nullptr ? node->props.str(tree::PropId::kKey) : nullptr;

      if (key == nullptr || key->empty()) continue;
      const std::optional<std::string> path = node_path(tree, index);

      if (!path) continue;
      entries.push_back({.path = *path, .kind = "probe", .bytes = {key->begin(), key->end()}});
    }

    return entries;
  }

  std::size_t restore(tree::Document& new_document,
                      std::span<const HandoffEntry> entries) override {
    return static_cast<std::size_t>(std::ranges::count_if(entries, [&new_document](const auto& e) {
      return find_node_path(new_document.tree(), e.path).has_value();
    }));
  }
};

}  // namespace

std::optional<std::string> node_path(const tree::Tree& tree, std::uint32_t index) {
  std::vector<std::string> parts;

  while (index != tree::Tree::root_index()) {
    const tree::Node* node = tree.node(index);

    if (node == nullptr || node->parent == 0) return std::nullopt;
    const tree::Node* parent = tree.node(node->parent);

    if (parent == nullptr) return std::nullopt;
    const auto found = std::ranges::find(parent->children, index);

    if (found == parent->children.end()) return std::nullopt;
    parts.push_back(segment_of(*node, static_cast<std::size_t>(found - parent->children.begin())));
    index = node->parent;
  }

  std::string path;

  for (const std::string& part : std::views::reverse(parts)) {
    if (!path.empty()) path += '/';
    path += part;
  }

  return path;
}

std::optional<std::uint32_t> find_node_path(const tree::Tree& tree, std::string_view path) {
  std::uint32_t index = tree::Tree::root_index();

  if (tree.node(index) == nullptr) return std::nullopt;

  for (const std::string_view part : split(path)) {
    const tree::Node* node = tree.node(index);
    std::optional<std::uint32_t> next;

    for (std::size_t position = 0; node != nullptr && position < node->children.size();
         ++position) {
      const std::uint32_t child = node->children.at(position);
      const tree::Node* candidate = tree.node(child);

      if (candidate != nullptr && segment_of(*candidate, position) == part) {
        next = child;

        break;
      }
    }

    if (!next) return std::nullopt;
    index = *next;
  }

  return index;
}

std::shared_ptr<ReloadHandoff> make_empty_handoff() { return std::make_shared<EmptyHandoff>(); }

std::shared_ptr<ReloadHandoff> make_probe_handoff() { return std::make_shared<ProbeHandoff>(); }

}  // namespace scx
