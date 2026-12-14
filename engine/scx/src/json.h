#pragma once

#include <cstddef>
#include <expected>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace scx::detail::json {

struct Member;

/** A parsed JSON value. Objects keep their members in file order. */
struct Value {
  std::variant<std::nullptr_t, bool, double, std::string, std::vector<Value>, std::vector<Member>>
      data;
};

struct Member {
  std::string key;
  Value value;
};

using Array = std::vector<Value>;
using Object = std::vector<Member>;

struct ParseError {
  std::size_t line = 1;
  std::size_t column = 1;
  std::string message;
};

/**
 * Parses exactly one JSON value (RFC 8259) and nothing after it. No comments, no trailing commas,
 * nesting up to 64 deep. The error says where the text stopped making sense.
 */
std::expected<Value, ParseError> parse(std::string_view text);

/** The member of an object, or nullptr when the value is not an object or lacks it. */
const Value* member(const Value& object, std::string_view key);

}  // namespace scx::detail::json
