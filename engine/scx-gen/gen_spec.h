#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "scx/tree/builder.h"

namespace scx::gen {

/**
 * The generated app of tools/tear (tear T2, D-63) as scx-gen reads it: the tree as mounted and the
 * tree after each edit, each a flat list of nodes with the index of the parent (the shape of
 * tools/tear/gen/spec.ts). The style of a node is already written as schema props, as @scx/solid
 * writes it: the TypeScript side expands the shorthands. The edits are the TypeScript model's own
 * results, so the reconciler is what turns one tree into the next.
 */
enum class Kind : std::uint8_t { kView, kText, kPressable, kTextInput };

struct Node {
  Kind kind = Kind::kView;
  std::optional<std::string> key;
  std::string text;
  std::vector<std::pair<tree::PropId, std::uint32_t>> props;
  std::vector<std::size_t> children;
};

/** One tree: node 0 is the root, children are indices into the list. */
using Tree = std::vector<Node>;

struct Spec {
  /** The tree as mounted, then the tree after each edit. */
  std::vector<Tree> states;
};

/** Reads the spec; a member it does not know, a wrong type, a prop that is not in the schema or a
 * parent that is not an earlier node is an error that names it. */
std::expected<Spec, std::string> parse_spec(std::string_view text);

}  // namespace scx::gen
