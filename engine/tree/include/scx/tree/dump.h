#pragma once

#include <string>

#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * The tree as stable JSON: for every node its id, type, key, set props (named, in schema order),
 * layout rect in logical points relative to its parent, and its children in order. The same tree
 * always gives the same bytes. Run layout first, or every rect is zero.
 */
std::string dump_json(const Tree& tree);

}  // namespace scx::tree
