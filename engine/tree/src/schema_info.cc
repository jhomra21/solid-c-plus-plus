#include "scx/tree/schema_info.h"

#include <array>
#include <cstddef>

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

/** The first entry `match` accepts, or nullptr. A plain loop reads the same under MSVC's STL and
 * libc++, whose array iterators differ (a class and a raw pointer). */
template <typename Info, std::size_t Count, typename Match>
const Info* find_info(const std::array<Info, Count>& table, Match match) {
  for (const Info& info : table) {
    if (match(info)) return &info;
  }

  return nullptr;
}

}  // namespace

const PropInfo* find_prop(std::uint32_t id) {
  return id < kPropIdLimit ? nth(kPropsById, id) : nullptr;
}

const PropInfo* find_prop(std::string_view name) {
  return find_info(kPropInfos, [&](const PropInfo& info) { return info.name == name; });
}

const OpInfo* find_op(std::uint32_t opcode) {
  return find_info(kOpInfos, [&](const OpInfo& info) {
    return static_cast<std::uint32_t>(info.opcode) == opcode;
  });
}

const CommandInfo* find_command(std::uint32_t id) {
  return find_info(kCommandInfos, [&](const CommandInfo& info) {
    return static_cast<std::uint32_t>(info.command) == id;
  });
}

const PropInfo& prop_info(PropId id) { return *nth(kPropsById, static_cast<std::size_t>(id)); }

bool is_element_type(std::uint32_t value) {
  return value >= 1 && value <= kElementTypeNames.size();
}

}  // namespace scx::tree
