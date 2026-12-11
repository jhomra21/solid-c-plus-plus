#include "scx/tree/schema_info.h"

#include <algorithm>
#include <array>

#include "scx/core/nth.h"

namespace scx::tree {

namespace {

using PropTable = std::array<const PropInfo*, kPropIdLimit>;

constexpr PropTable build_prop_table() {
  PropTable table{};

  for (const PropInfo& info : kPropInfos) nth(table, static_cast<std::size_t>(info.id)) = &info;

  return table;
}

constexpr PropTable kPropsById = build_prop_table();

}  // namespace

const PropInfo* find_prop(std::uint32_t id) {
  return id < kPropIdLimit ? nth(kPropsById, id) : nullptr;
}

const PropInfo* find_prop(std::string_view name) {
  const auto found =
      std::ranges::find_if(kPropInfos, [&](const PropInfo& info) { return info.name == name; });

  return found == kPropInfos.end() ? nullptr : &*found;
}

const OpInfo* find_op(std::uint32_t opcode) {
  const auto found = std::ranges::find_if(kOpInfos, [&](const OpInfo& info) {
    return static_cast<std::uint32_t>(info.opcode) == opcode;
  });

  return found == kOpInfos.end() ? nullptr : &*found;
}

const CommandInfo* find_command(std::uint32_t id) {
  const auto found = std::ranges::find_if(kCommandInfos, [&](const CommandInfo& info) {
    return static_cast<std::uint32_t>(info.command) == id;
  });

  return found == kCommandInfos.end() ? nullptr : &*found;
}

const PropInfo& prop_info(PropId id) { return *nth(kPropsById, static_cast<std::size_t>(id)); }

bool is_element_type(std::uint32_t value) {
  return value >= 1 && value <= kElementTypeNames.size();
}

}  // namespace scx::tree
