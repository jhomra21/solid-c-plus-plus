#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

/** JSON text in and out. Services use it on their own thread, so nothing here has state. */
namespace scx::json {

struct Member;

/** A JSON value. Objects keep their members in order. */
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

/** Why a value has no JSON text. */
enum class PrintProblem : std::uint8_t {
  /** The text would be longer than the limit. */
  kTooLong,
  /** A string or a member name is not UTF-8. */
  kBadText,
  /** A number is infinite or not a number. */
  kBadNumber,
  /** Nested deeper than parse() takes. */
  kTooDeep,
};

/**
 * The value as JSON with no spaces, at most `limit` bytes. Numbers are the shortest text that reads
 * back as the same double. It stops at the first byte past the limit, so a huge value costs no more
 * than the limit.
 */
std::expected<std::string, PrintProblem> print(const Value& value, std::size_t limit);

}  // namespace scx::json
