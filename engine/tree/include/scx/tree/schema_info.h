#pragma once

#include <cstdint>
#include <string_view>

#include "scx/tree/schema.h"

namespace scx::tree {

/** The schema entry for a wire value or a name, or nullptr when there is none. */
const PropInfo* find_prop(std::uint32_t id);
const PropInfo* find_prop(std::string_view name);
const OpInfo* find_op(std::uint32_t opcode);
const CommandInfo* find_command(std::uint32_t id);

/** For an id that came from the enum, so it is always known. */
const PropInfo& prop_info(PropId id);

/** Whether a wire value names an element type. */
bool is_element_type(std::uint32_t value);

}  // namespace scx::tree
