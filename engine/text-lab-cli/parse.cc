#include <array>
#include <cmath>
#include <limits>
#include <utility>
#include <variant>

#include "operations.h"
#include "scx/core/json.h"

namespace scx::text_lab {

namespace {

template <typename Value>
using Names = std::pair<std::string_view, Value>;

constexpr auto kDirections = std::to_array<Names<text::Direction>>({
    {"auto", text::Direction::kAuto},
    {"ltr", text::Direction::kLtr},
    {"rtl", text::Direction::kRtl},
});

constexpr auto kWraps = std::to_array<Names<text::Wrap>>({
    {"wrap", text::Wrap::kWrap},
    {"none", text::Wrap::kNone},
});

constexpr auto kAligns = std::to_array<Names<text::Align>>({
    {"start", text::Align::kStart},
    {"end", text::Align::kEnd},
    {"left", text::Align::kLeft},
    {"right", text::Align::kRight},
    {"center", text::Align::kCenter},
});

constexpr auto kOverflows = std::to_array<Names<text::Overflow>>({
    {"clip", text::Overflow::kClip},
    {"ellipsis", text::Overflow::kEllipsis},
});

constexpr auto kDetails = std::to_array<Names<Detail>>({
    {"size", Detail::kSize},
    {"lines", Detail::kLines},
    {"glyphs", Detail::kGlyphs},
});

/** Reads the members of one operation. The first wrong one is the error. */
class Reader {
 public:
  explicit Reader(const json::Value& from) : from_(&from) {}

  void text(std::string_view key, std::string& out) {
    const json::Value* value = json::member(*from_, key);

    if (value == nullptr) return;

    if (const auto* found = std::get_if<std::string>(&value->data); found != nullptr) {
      out = *found;
    } else {
      fail(key, "a string");
    }
  }

  void number(std::string_view key, double& out) {
    const json::Value* value = json::member(*from_, key);

    if (value == nullptr) return;

    if (const auto* found = std::get_if<double>(&value->data); found != nullptr) {
      out = *found;
    } else {
      fail(key, "a number");
    }
  }

  template <typename Whole>
  void whole(std::string_view key, Whole& out) {
    double value = out;

    number(key, value);

    if (value != std::floor(value) || value < std::numeric_limits<Whole>::min() ||
        value > std::numeric_limits<Whole>::max()) {
      fail(key, "a whole number in range");
    } else {
      out = static_cast<Whole>(value);
    }
  }

  template <typename Choices, typename Value>
  void choice(std::string_view key, const Choices& choices, Value& out) {
    std::string name;

    text(key, name);

    if (name.empty()) return;

    for (const auto& [known, value] : choices) {
      if (known == name) {
        out = value;

        return;
      }
    }

    fail(key, "one of its names");
  }

  /** A list of pairs of whole numbers. */
  void pairs(std::string_view key, std::vector<Pair>& out) {
    const json::Value* value = json::member(*from_, key);

    if (value == nullptr) return;
    const auto* list = std::get_if<json::Array>(&value->data);

    if (list == nullptr) {
      fail(key, "a list of pairs");

      return;
    }

    for (const json::Value& item : *list) out.push_back(pair(key, item));
  }

  const std::string& error() const { return error_; }

 private:
  Pair pair(std::string_view key, const json::Value& item) {
    const auto* both = std::get_if<json::Array>(&item.data);

    if (both == nullptr || both->size() != 2) {
      fail(key, "a list of pairs");

      return {};
    }

    return {.first = whole_of(key, both->front()), .second = whole_of(key, both->back())};
  }

  std::int32_t whole_of(std::string_view key, const json::Value& item) {
    const auto* number = std::get_if<double>(&item.data);

    if (number == nullptr || std::abs(*number) > std::numeric_limits<std::int32_t>::max()) {
      fail(key, "pairs of numbers in range");

      return 0;
    }

    return static_cast<std::int32_t>(*number);
  }

  void fail(std::string_view key, std::string_view wanted) {
    if (error_.empty()) error_ = std::string(key) + " has to be " + std::string(wanted);
  }

  const json::Value* from_;
  std::string error_;
};

std::expected<Operation, std::string> read(const json::Value& value) {
  Operation made;
  Reader reader(value);
  double weight = made.style.weight;
  double line_height = made.spec.line_height_px;

  reader.text("op", made.op);
  reader.text("text", made.text);
  reader.text("name", made.name);
  reader.whole("size_units", made.style.size_units);
  reader.number("weight", weight);
  reader.choice("direction", kDirections, made.style.direction);
  reader.whole("width", made.spec.width_px);
  reader.number("line_height", line_height);
  reader.whole("break_size", made.spec.break_size_units);
  reader.whole("break_width", made.spec.break_width_units);
  reader.whole("max_lines", made.spec.max_lines);
  reader.choice("wrap", kWraps, made.spec.wrap);
  reader.choice("align", kAligns, made.spec.align);
  reader.choice("overflow", kOverflows, made.spec.overflow);
  reader.choice("detail", kDetails, made.detail);
  reader.number("value", made.value);
  reader.pairs("points", made.points);
  reader.pairs("ranges", made.ranges);

  if (!reader.error().empty()) return std::unexpected(reader.error());

  if (made.op.empty()) return std::unexpected("an operation has no op");
  made.style.weight = static_cast<float>(weight);
  made.spec.line_height_px = static_cast<float>(line_height);

  return made;
}

}  // namespace

std::expected<Operations, std::string> parse_operations(std::string_view json) {
  const auto parsed = json::parse(json);

  if (!parsed) {
    return std::unexpected("line " + std::to_string(parsed.error().line) +
                           " of the operations: " + parsed.error().message);
  }

  const auto* list = std::get_if<json::Array>(&parsed->data);

  if (list == nullptr) return std::unexpected("the operations are not a JSON array");
  Operations made;

  for (const json::Value& value : *list) {
    auto operation = read(value);

    if (!operation) return std::unexpected(operation.error());
    made.push_back(std::move(*operation));
  }

  return made;
}

}  // namespace scx::text_lab
