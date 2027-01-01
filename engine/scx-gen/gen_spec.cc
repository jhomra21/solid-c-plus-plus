#include "gen_spec.h"

#include <cmath>
#include <format>

#include "../scx/src/json.h"
#include "scx/core/nth.h"
#include "scx/tree/schema_info.h"

namespace scx::gen {

namespace {

namespace json = scx::detail::json;

using Result = std::expected<void, std::string>;

std::unexpected<std::string> bad(std::string message) {
  return std::unexpected(std::move(message));
}

const std::string* text_of(const json::Value* value) {
  return value != nullptr ? std::get_if<std::string>(&value->data) : nullptr;
}

/** A prop name of the TypeScript side (camelCase) as the schema writes it (snake_case). */
std::string snake(const std::string& name) {
  std::string out;

  for (const char letter : name) {
    if (letter >= 'A' && letter <= 'Z') {
      out.push_back('_');
      out.push_back(static_cast<char>(letter - 'A' + 'a'));
    } else {
      out.push_back(letter);
    }
  }

  return out;
}

Result known_members(const json::Value& object, std::initializer_list<std::string_view> names,
                     std::string_view where) {
  const auto* members = std::get_if<json::Object>(&object.data);

  if (members == nullptr) return bad(std::format("{} must be an object", where));

  for (const json::Member& member : *members) {
    bool found = false;

    for (const std::string_view name : names) found = found || member.key == name;

    if (!found)
      return bad(
          std::format("{} has a member \"{}\" that scx-gen does not know", where, member.key));
  }

  return {};
}

Result read_prop(const json::Value& entry, Node& node, std::string_view where) {
  if (auto known = known_members(entry, {"prop", "bits"}, where); !known) return known;
  const std::string* name = text_of(json::member(entry, "prop"));
  const json::Value* bits = json::member(entry, "bits");
  const double* number = bits != nullptr ? std::get_if<double>(&bits->data) : nullptr;

  if (name == nullptr || number == nullptr || *number < 0 || *number > 4294967295.0 ||
      *number != std::floor(*number)) {
    return bad(std::format("{}: a prop needs a name and a whole word from 0 to 2^32 - 1", where));
  }

  const tree::PropInfo* info = tree::find_prop(snake(*name));

  if (info == nullptr)
    return bad(std::format("{}: \"{}\" is not a prop of the schema", where, *name));
  node.props.emplace_back(info->id, static_cast<std::uint32_t>(*number));

  return {};
}

Result read_props(const json::Value& value, Node& node, std::string_view where) {
  const auto* list = std::get_if<json::Array>(&value.data);

  if (list == nullptr) return bad(std::format("{}: props must be an array", where));

  for (const json::Value& entry : *list) {
    if (auto read = read_prop(entry, node, where); !read) return read;
  }

  return {};
}

std::optional<Kind> kind_of(const std::string* name) {
  if (name == nullptr) return std::nullopt;

  if (*name == "View") return Kind::kView;

  if (*name == "Text") return Kind::kText;

  if (*name == "Pressable") return Kind::kPressable;

  if (*name == "TextInput") return Kind::kTextInput;

  return std::nullopt;
}

/** A parent is an earlier node that takes children; the first node alone has none. */
Result check_parent(const Tree& so_far, long parent, std::string_view where) {
  if (parent < -1 || (parent >= 0 && static_cast<std::size_t>(parent) >= so_far.size()) ||
      (parent == -1) != so_far.empty()) {
    return bad(std::format("{}: parent {} is not an earlier node", where, parent));
  }

  if (parent >= 0 && nth(so_far, static_cast<std::size_t>(parent)).kind == Kind::kText) {
    return bad(std::format("{}: the parent is a Text", where));
  }

  if (parent >= 0 && nth(so_far, static_cast<std::size_t>(parent)).kind == Kind::kTextInput) {
    return bad(std::format("{}: the parent is a TextInput", where));
  }

  return {};
}

Result read_parent(const json::Value& value, const Tree& so_far, Node& node, long& parent,
                   std::string_view where) {
  const json::Value* at = json::member(value, "parent");
  const double* number = at != nullptr ? std::get_if<double>(&at->data) : nullptr;
  const std::optional<Kind> kind = kind_of(text_of(json::member(value, "kind")));

  if (number == nullptr || !kind)
    return bad(
        std::format("{} needs a parent and a kind of View, Text, Pressable or TextInput", where));
  parent = static_cast<long>(*number);
  node.kind = *kind;

  return check_parent(so_far, parent, where);
}

Result read_leaf_fields(const json::Value& value, Node& node, std::string_view where) {
  if (const json::Value* key = json::member(value, "key"); key != nullptr) {
    const std::string* name = text_of(key);

    if (name == nullptr) return bad(std::format("{}: key must be a string", where));
    node.key = *name;
  }

  if (const json::Value* text = json::member(value, "text"); text != nullptr) {
    const std::string* content = text_of(text);

    if (content == nullptr || node.kind != Kind::kText)
      return bad(std::format("{}: only a Text has text, and it is a string", where));
    node.text = *content;
  }

  return {};
}

Result read_node(const json::Value& value, const Tree& so_far, Node& node, long& parent,
                 std::string_view where) {
  if (auto known = known_members(value, {"parent", "kind", "key", "text", "props"}, where);
      !known) {
    return known;
  }

  if (auto read = read_parent(value, so_far, node, parent, where); !read) return read;

  if (auto read = read_leaf_fields(value, node, where); !read) return read;

  if (const json::Value* props = json::member(value, "props"); props != nullptr)
    return read_props(*props, node, where);

  return {};
}

std::expected<Tree, std::string> read_tree(const json::Value& list, std::string_view where) {
  const auto* nodes = std::get_if<json::Array>(&list.data);

  if (nodes == nullptr || nodes->empty())
    return bad(std::format("{} must be a list of at least one node", where));
  Tree tree;

  for (const json::Value& value : *nodes) {
    Node node;
    long parent = -1;
    const std::string label = std::format("{} node {}", where, tree.size());

    if (auto read = read_node(value, tree, node, parent, label); !read)
      return std::unexpected(read.error());

    if (node.kind == Kind::kText && node.text.empty() && json::member(value, "text") == nullptr) {
      return bad(std::format("{}: a Text has no text", label));
    }

    if (parent >= 0) nth(tree, static_cast<std::size_t>(parent)).children.push_back(tree.size());
    tree.push_back(std::move(node));
  }

  return tree;
}

Result read_edits(const json::Value& edits, Spec& spec) {
  const auto* list = std::get_if<json::Array>(&edits.data);

  if (list == nullptr) return bad("edits must be a list");

  for (const json::Value& edit : *list) {
    const std::string where = std::format("edit {}", spec.states.size());

    if (auto known = known_members(edit, {"nodes"}, where); !known) return known;
    const json::Value* after = json::member(edit, "nodes");

    if (after == nullptr) return bad(std::format("{} has no nodes", where));
    auto next = read_tree(*after, where);

    if (!next) return bad(next.error());
    spec.states.push_back(std::move(*next));
  }

  return {};
}

}  // namespace

std::expected<Spec, std::string> parse_spec(std::string_view text) {
  auto parsed = json::parse(text);

  if (!parsed) {
    return bad(std::format("line {}, column {}: {}", parsed.error().line, parsed.error().column,
                           parsed.error().message));
  }

  if (auto known = known_members(*parsed, {"nodes", "edits"}, "the spec"); !known)
    return bad(known.error());
  const json::Value* nodes = json::member(*parsed, "nodes");

  if (nodes == nullptr) return bad("the spec has no nodes");
  Spec spec;

  auto mounted = read_tree(*nodes, "nodes");

  if (!mounted) return std::unexpected(mounted.error());
  spec.states.push_back(std::move(*mounted));

  if (const json::Value* edits = json::member(*parsed, "edits"); edits != nullptr) {
    if (auto read = read_edits(*edits, spec); !read) return bad(read.error());
  }

  return spec;
}

}  // namespace scx::gen
