#include "scx/tree/dump.h"

#include <format>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/schema_info.h"

namespace scx::tree {

namespace {

void append_escaped(std::string& out, std::string_view text) {
  out += '"';

  for (const char letter : text) {
    const auto code = static_cast<unsigned char>(letter);

    if (letter == '"' || letter == '\\') {
      out += '\\';
      out += letter;
    } else if (code < 0x20) {
      out += std::format("\\u{:04x}", code);
    } else {
      out += letter;
    }
  }

  out += '"';
}

void append_value(std::string& out, const PropStore& props, const PropInfo& info) {
  switch (info.kind) {
    case PropKind::kF32:
      out += std::format("{}", props.f32(info.id));
      break;
    case PropKind::kU32:
      out += std::format("{}", props.u32(info.id));
      break;
    case PropKind::kEnum:
      append_escaped(out, nth(info.names, props.u32(info.id)));
      break;
    case PropKind::kColor:
      out += std::format("\"#{:08x}\"", props.u32(info.id));
      break;
    case PropKind::kStr:
      append_escaped(out, *props.str(info.id));
      break;
  }
}

void append_props(std::string& out, const PropStore& props, const std::string& pad) {
  bool first = true;

  for (std::uint32_t id = 1; id < kPropIdLimit; ++id) {
    const PropInfo* info = find_prop(id);

    if (info == nullptr || info->id == PropId::kKey || !props.has(info->id)) continue;
    out += first ? "\n" : ",\n";
    first = false;
    out += pad + "    ";
    append_escaped(out, info->name);
    out += ": ";
    append_value(out, props, *info);
  }

  out += first ? "}" : "\n" + pad + "  }";
}

void append_rect(std::string& out, const Rect& rect) {
  out += std::format(R"({{"x": {}, "y": {}, "width": {}, "height": {}}})", rect.x, rect.y,
                     rect.width, rect.height);
}

void append_node(std::string& out, const Tree& tree, std::uint32_t index, int depth);

void append_children(std::string& out, const Tree& tree, const Node& node, int depth) {
  const std::string pad(static_cast<std::size_t>(depth) * 2, ' ');

  if (node.children.empty()) {
    out += "[]";

    return;
  }

  out += "[\n";

  for (std::size_t child = 0; child < node.children.size(); ++child) {
    out += child == 0 ? "" : ",\n";
    append_node(out, tree, nth(node.children, child), depth + 2);
  }

  out += "\n" + pad + "  ]";
}

void append_node(std::string& out, const Tree& tree, std::uint32_t index, int depth) {
  const Node& node = *tree.node(index);
  const std::string pad(static_cast<std::size_t>(depth) * 2, ' ');

  out += pad + std::format(R"({{"id": {}, )", tree.id_of(index));

  if (node.is_text_node) {
    out += R"("type": "text_node", "text": )";
    append_escaped(out, node.text);
    out += '}';

    return;
  }

  out += std::format(R"("type": "{}", "key": )",
                     nth(kElementTypeNames, static_cast<std::size_t>(node.type) - 1));

  if (const std::string* key = node.props.str(PropId::kKey)) {
    append_escaped(out, *key);
  } else {
    out += "null";
  }

  out += R"(, "rect": )";
  Rect shown = node.rect;

  if (node.type == ElementType::kText && planted::active(planted::kDumpTextWidth))
    shown.width += 0.5F;
  append_rect(out, shown);
  out += ",\n" + pad + R"(  "props": {)";
  append_props(out, node.props, pad);
  out += ",\n" + pad + R"(  "children": )";
  append_children(out, tree, node, depth);
  out += '}';
}

}  // namespace

std::string prop_text(const PropStore& props, const PropInfo& info) {
  switch (info.kind) {
    case PropKind::kF32:
      return std::format("{}", props.f32(info.id));
    case PropKind::kU32:
      return std::format("{}", props.u32(info.id));
    case PropKind::kEnum:
      return std::string(nth(info.names, props.u32(info.id)));
    case PropKind::kColor:
      return std::format("#{:08x}", props.u32(info.id));
    case PropKind::kStr:
      return *props.str(info.id);
  }

  return {};
}

std::string json_string(std::string_view text) {
  std::string out;

  append_escaped(out, text);

  return out;
}

std::string dump_json(const Tree& tree) {
  std::string out;

  append_node(out, tree, Tree::root_index(), 0);
  out += '\n';

  return out;
}

}  // namespace scx::tree
