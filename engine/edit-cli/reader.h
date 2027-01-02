#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/json.h"
#include "scx/edit/edit_state.h"

namespace scx::edit_cli {

/** Reads the members of one operation. The first one that is wrong, or that nobody read, is the
 * error, so that no test passes because of a name it spelled wrong. */
class Reader {
 public:
  explicit Reader(const json::Value& from) : from_(&from) {}

  std::string text(std::string_view key);
  bool flag(std::string_view key);
  std::uint32_t number(std::string_view key, std::uint32_t otherwise = 0);
  /** Hexadecimal digits, for text that JSON cannot carry. */
  std::string bytes(std::string_view key);
  /** A list of [start, end, target], where target is 0 or 1. */
  std::vector<edit::Clause> clauses(std::string_view key);
  bool has(std::string_view key) const { return json::member(*from_, key) != nullptr; }

  /** Empty when every member was read and right. */
  std::string problem() const;

 private:
  const json::Value* find(std::string_view key);
  std::uint32_t whole(std::string_view key, const json::Value& value);
  void fail(std::string_view key, std::string_view wanted);

  const json::Value* from_;
  std::vector<std::string> read_;
  std::string error_;
};

}  // namespace scx::edit_cli
