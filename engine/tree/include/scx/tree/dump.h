#pragma once

#include <string>
#include <string_view>

#include "scx/tree/schema.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * The tree as stable JSON: for every node its id, type, key, set props (named, in schema order),
 * layout rect in logical points relative to its parent, and its children in order. The same tree
 * always gives the same bytes. Run layout first, or every rect is zero.
 */
std::string dump_json(const Tree& tree);

/**
 * A set prop's value as text: a number as the dump writes it, an enum's name, a color as
 * `#rrggbbaa`, a string as it is. The prop must be set.
 */
std::string prop_text(const PropStore& props, const PropInfo& info);

/** The text as a JSON string literal, quotes included. */
std::string json_string(std::string_view text);

}  // namespace scx::tree
