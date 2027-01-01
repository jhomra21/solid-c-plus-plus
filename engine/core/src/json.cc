#include "scx/core/json.h"

#include <array>
#include <charconv>
#include <cmath>
#include <format>
#include <optional>

#include "scx/core/nth.h"
#include "scx/core/utf8.h"

namespace scx::json {

namespace {

constexpr int kMaxDepth = 64;

class Parser {
 public:
  explicit Parser(std::string_view text) : text_(text) {}

  std::expected<Value, ParseError> run() {
    skip_space();
    auto value = parse_value(0);

    if (!value) return value;
    skip_space();

    if (at_ != text_.size()) return fail("text after the value");

    return value;
  }

 private:
  using Result = std::expected<Value, ParseError>;

  std::unexpected<ParseError> fail(std::string message) const {
    std::size_t line = 1;
    std::size_t column = 1;

    for (std::size_t i = 0; i < at_ && i < text_.size(); ++i) {
      if (nth(text_, i) == '\n') {
        ++line;
        column = 1;
      } else {
        ++column;
      }
    }

    return std::unexpected(
        ParseError{.line = line, .column = column, .message = std::move(message)});
  }

  bool done() const { return at_ >= text_.size(); }
  char peek() const { return done() ? '\0' : nth(text_, at_); }

  void skip_space() {
    while (!done() && (peek() == ' ' || peek() == '\t' || peek() == '\n' || peek() == '\r')) ++at_;
  }

  bool take(char letter) {
    if (peek() != letter || done()) return false;
    ++at_;

    return true;
  }

  Result parse_value(int depth) {
    if (depth > kMaxDepth) return fail("nesting is deeper than 64");

    if (done()) return fail("the text ends where a value should be");

    switch (peek()) {
      case '{':
        return parse_object(depth);
      case '[':
        return parse_array(depth);
      case '"':
        return parse_string_value();
      case 't':
        return parse_word("true", Value{true});
      case 'f':
        return parse_word("false", Value{false});
      case 'n':
        return parse_word("null", Value{nullptr});
      default:
        return parse_number();
    }
  }

  Result parse_word(std::string_view word, Value value) {
    if (text_.substr(at_, word.size()) != word) return fail("not a JSON value");
    at_ += word.size();

    return value;
  }

  Result parse_number() {
    const std::size_t start = at_;

    if (peek() == '-') ++at_;

    if (!std::isdigit(static_cast<unsigned char>(peek()))) {
      at_ = start;

      return fail("not a JSON value");
    }

    if (has_leading_zero()) return fail("a number cannot have a leading zero");

    while (std::isdigit(static_cast<unsigned char>(peek()))) ++at_;

    if (!scan_fraction() || !scan_exponent()) return fail("a number is cut short");
    double number = 0;
    const auto parsed = std::from_chars(text_.data() + start, text_.data() + at_, number);

    if (parsed.ec != std::errc() || !std::isfinite(number)) {
      return fail("a number is out of range");
    }

    return Value{number};
  }

  /** JSON has no leading zeros: 0 is a whole number, 01 is not. */
  bool has_leading_zero() const {
    return peek() == '0' && at_ + 1 < text_.size() &&
           std::isdigit(static_cast<unsigned char>(nth(text_, at_ + 1)));
  }

  bool scan_digits() {
    if (!std::isdigit(static_cast<unsigned char>(peek()))) return false;

    while (std::isdigit(static_cast<unsigned char>(peek()))) ++at_;

    return true;
  }

  bool scan_fraction() { return !take('.') || scan_digits(); }

  bool scan_exponent() {
    if (!take('e') && !take('E')) return true;

    if (!take('+')) take('-');

    return scan_digits();
  }

  std::expected<unsigned, ParseError> parse_hex4() {
    unsigned code = 0;

    for (int i = 0; i < 4; ++i) {
      const char digit = peek();
      unsigned part = 0;

      if (digit >= '0' && digit <= '9') {
        part = static_cast<unsigned>(digit - '0');
      } else if (digit >= 'a' && digit <= 'f') {
        part = static_cast<unsigned>(digit - 'a') + 10;
      } else if (digit >= 'A' && digit <= 'F') {
        part = static_cast<unsigned>(digit - 'A') + 10;
      } else {
        return fail("a \\u escape needs four hex digits");
      }

      code = (code * 16) + part;
      ++at_;
    }

    return code;
  }

  static void append_utf8(std::string& out, unsigned code) {
    if (code < 0x80U) {
      out += static_cast<char>(code);
    } else if (code < 0x800U) {
      out += static_cast<char>(0xC0U | (code >> 6U));
      out += static_cast<char>(0x80U | (code & 0x3FU));
    } else if (code < 0x10000U) {
      out += static_cast<char>(0xE0U | (code >> 12U));
      out += static_cast<char>(0x80U | ((code >> 6U) & 0x3FU));
      out += static_cast<char>(0x80U | (code & 0x3FU));
    } else {
      out += static_cast<char>(0xF0U | (code >> 18U));
      out += static_cast<char>(0x80U | ((code >> 12U) & 0x3FU));
      out += static_cast<char>(0x80U | ((code >> 6U) & 0x3FU));
      out += static_cast<char>(0x80U | (code & 0x3FU));
    }
  }

  /** The code point of a high surrogate and the \\u escape that must follow it. */
  std::expected<unsigned, ParseError> join_surrogates(unsigned high) {
    if (!take('\\') || !take('u')) return fail("a high surrogate needs a low one after it");
    auto low = parse_hex4();

    if (!low) return std::unexpected(low.error());

    if (*low < 0xDC00 || *low > 0xDFFF) return fail("a high surrogate needs a low one after it");

    return 0x10000U + ((high - 0xD800U) << 10U) + (*low - 0xDC00U);
  }

  std::expected<void, ParseError> parse_unicode_escape(std::string& out) {
    auto code = parse_hex4();

    if (!code) return std::unexpected(code.error());

    if (*code >= 0xD800 && *code < 0xDC00) {
      auto pair = join_surrogates(*code);

      if (!pair) return std::unexpected(pair.error());
      *code = *pair;
    } else if (*code >= 0xDC00 && *code <= 0xDFFF) {
      return fail("a low surrogate with no high one before it");
    }

    append_utf8(out, *code);

    return {};
  }

  std::expected<void, ParseError> parse_escape(std::string& out) {
    const char letter = peek();

    ++at_;

    switch (letter) {
      case '"':
      case '\\':
      case '/':
        out += letter;

        return {};
      case 'b':
        out += '\b';

        return {};
      case 'f':
        out += '\f';

        return {};
      case 'n':
        out += '\n';

        return {};
      case 'r':
        out += '\r';

        return {};
      case 't':
        out += '\t';

        return {};
      case 'u':
        return parse_unicode_escape(out);
      default:
        --at_;

        return fail("not a JSON escape");
    }
  }

  std::expected<std::string, ParseError> parse_string() {
    ++at_;
    std::string out;

    while (!done() && peek() != '"') {
      const auto letter = static_cast<unsigned char>(peek());

      if (letter < 0x20) return fail("a string holds a raw control character");
      ++at_;

      if (letter != '\\') {
        out += static_cast<char>(letter);
      } else if (auto escaped = parse_escape(out); !escaped) {
        return std::unexpected(escaped.error());
      }
    }

    if (!take('"')) return fail("a string is not closed");

    return out;
  }

  Result parse_string_value() {
    auto text = parse_string();

    if (!text) return std::unexpected(text.error());

    return Value{std::move(*text)};
  }

  Result parse_array(int depth) {
    ++at_;
    Array items;

    skip_space();

    if (take(']')) return Value{std::move(items)};

    for (;;) {
      skip_space();
      auto item = parse_value(depth + 1);

      if (!item) return item;
      items.push_back(std::move(*item));
      skip_space();

      if (take(']')) return Value{std::move(items)};

      if (!take(',')) return fail("expected , or ]");
    }
  }

  Result parse_object(int depth) {
    ++at_;
    Object members;

    skip_space();

    if (take('}')) return Value{std::move(members)};

    for (;;) {
      skip_space();

      if (peek() != '"') return fail("expected a member name");
      auto key = parse_string();

      if (!key) return std::unexpected(key.error());
      skip_space();

      if (!take(':')) return fail("expected :");
      skip_space();
      auto value = parse_value(depth + 1);

      if (!value) return value;
      members.push_back({.key = std::move(*key), .value = std::move(*value)});
      skip_space();

      if (take('}')) return Value{std::move(members)};

      if (!take(',')) return fail("expected , or }");
    }
  }

  std::string_view text_;
  std::size_t at_ = 0;
};

class Printer {
 public:
  explicit Printer(std::size_t limit) : limit_(limit) {}

  std::expected<std::string, PrintProblem> run(const Value& value) {
    if (print_value(value, 0)) return std::move(out_);

    return std::unexpected(problem_);
  }

 private:
  /** Every print function returns false once there is a problem, and nothing is printed after it.
   */
  bool fail(PrintProblem problem) {
    problem_ = problem;

    return false;
  }

  bool put(std::string_view text) {
    if (text.size() > limit_ - out_.size()) return fail(PrintProblem::kTooLong);
    out_ += text;

    return true;
  }

  bool print_value(const Value& value, int depth) {
    if (depth > kMaxDepth) return fail(PrintProblem::kTooDeep);

    if (const auto* flag = std::get_if<bool>(&value.data)) return put(*flag ? "true" : "false");

    if (const auto* number = std::get_if<double>(&value.data)) return print_number(*number);

    if (const auto* text = std::get_if<std::string>(&value.data)) return print_string(*text);

    if (const auto* items = std::get_if<Array>(&value.data)) return print_array(*items, depth);

    if (const auto* members = std::get_if<Object>(&value.data))
      return print_object(*members, depth);

    return put("null");
  }

  bool print_number(double number) {
    if (!std::isfinite(number)) return fail(PrintProblem::kBadNumber);
    // The longest shortest form of a double has 24 characters.
    std::array<char, 32> digits{};
    const auto written = std::to_chars(digits.data(), digits.data() + digits.size(), number);

    return put({digits.data(), written.ptr});
  }

  bool print_string(std::string_view text) {
    // Before it is looked at: a string over the limit is not worth a pass.
    if (text.size() > limit_) return fail(PrintProblem::kTooLong);

    if (!is_valid_utf8(text)) return fail(PrintProblem::kBadText);

    return put("\"") && put_escaped(text) && put("\"");
  }

  static bool needs_escape(char letter) {
    return letter == '"' || letter == '\\' || static_cast<unsigned char>(letter) < 0x20;
  }

  bool put_escaped(std::string_view text) {
    std::size_t plain = 0;

    for (std::size_t at = 0; at < text.size(); ++at) {
      const char letter = nth(text, at);

      if (!needs_escape(letter)) continue;

      if (!put(text.substr(plain, at - plain)) || !put_escape(letter)) return false;
      plain = at + 1;
    }

    return put(text.substr(plain));
  }

  /** The short escapes are those of JSON.stringify, so a text is no longer here than JS made it. */
  bool put_escape(char letter) {
    switch (letter) {
      case '"':
        return put(R"(\")");
      case '\\':
        return put(R"(\\)");
      case '\b':
        return put(R"(\b)");
      case '\f':
        return put(R"(\f)");
      case '\n':
        return put(R"(\n)");
      case '\r':
        return put(R"(\r)");
      case '\t':
        return put(R"(\t)");
      default:
        return put(std::format("\\u{:04x}", static_cast<unsigned char>(letter)));
    }
  }

  bool print_array(const Array& items, int depth) {
    std::string_view before = "[";

    for (const Value& item : items) {
      if (!put(before) || !print_value(item, depth + 1)) return false;
      before = ",";
    }

    return put(items.empty() ? "[]" : "]");
  }

  bool print_object(const Object& members, int depth) {
    std::string_view before = "{";

    for (const Member& member : members) {
      if (!put(before) || !print_string(member.key) || !put(":") ||
          !print_value(member.value, depth + 1)) {
        return false;
      }

      before = ",";
    }

    return put(members.empty() ? "{}" : "}");
  }

  std::size_t limit_;
  std::string out_;
  PrintProblem problem_ = PrintProblem::kTooLong;
};

}  // namespace

std::expected<std::string, PrintProblem> print(const Value& value, std::size_t limit) {
  return Printer(limit).run(value);
}

std::expected<Value, ParseError> parse(std::string_view text) { return Parser(text).run(); }

const Value* member(const Value& object, std::string_view key) {
  const auto* members = std::get_if<Object>(&object.data);

  if (members == nullptr) return nullptr;

  for (const Member& entry : *members) {
    if (entry.key == key) return &entry.value;
  }

  return nullptr;
}

}  // namespace scx::json
