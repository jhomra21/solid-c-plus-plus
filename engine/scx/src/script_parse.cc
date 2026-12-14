#include <cmath>
#include <format>
#include <fstream>
#include <set>
#include <sstream>

#include "json.h"
#include "script.h"
#include "scx/tree/schema_info.h"

namespace scx::detail {

namespace {

template <typename T>
using Parsed = std::expected<T, std::string>;

/** Reads the fields of one step object, and refuses any that nobody asked for. */
class Fields {
 public:
  Fields(const json::Object& object, std::size_t number) : object_(&object), number_(number) {}

  std::string where(std::string_view name) const {
    return std::format("--script step {}: \"{}\"", number_, name);
  }

  const json::Value* raw(std::string_view name) {
    seen_.insert(std::string(name));

    for (const json::Member& member : *object_) {
      if (member.key == name) return &member.value;
    }

    return nullptr;
  }

  Parsed<std::optional<std::string>> text(std::string_view name) {
    const json::Value* value = raw(name);

    if (value == nullptr) return std::optional<std::string>();
    const auto* text = std::get_if<std::string>(&value->data);

    if (text == nullptr) return std::unexpected(where(name) + " must be a string");

    return std::optional<std::string>(*text);
  }

  Parsed<std::optional<double>> number(std::string_view name) {
    const json::Value* value = raw(name);

    if (value == nullptr) return std::optional<double>();
    const auto* number = std::get_if<double>(&value->data);

    if (number == nullptr) return std::unexpected(where(name) + " must be a number");

    return std::optional<double>(*number);
  }

  Parsed<std::optional<bool>> boolean(std::string_view name) {
    const json::Value* value = raw(name);

    if (value == nullptr) return std::optional<bool>();
    const auto* flag = std::get_if<bool>(&value->data);

    if (flag == nullptr) return std::unexpected(where(name) + " must be true or false");

    return std::optional<bool>(*flag);
  }

  /** Every member must have been asked for. */
  Parsed<void> finish() const {
    for (const json::Member& member : *object_) {
      if (!seen_.contains(member.key)) {
        return std::unexpected(
            std::format("--script step {}: unknown field \"{}\"", number_, member.key));
      }
    }

    return {};
  }

 private:
  const json::Object* object_;
  std::size_t number_;
  std::set<std::string> seen_;
};

Parsed<std::string> required_text(Fields& fields, std::string_view name) {
  auto text = fields.text(name);

  if (!text) return std::unexpected(text.error());

  if (!text->has_value() || (*text)->empty()) {
    return std::unexpected(fields.where(name) + " is required and must not be empty");
  }

  return **text;
}

Parsed<double> required_number(Fields& fields, std::string_view name) {
  auto number = fields.number(name);

  if (!number) return std::unexpected(number.error());

  if (!number->has_value()) return std::unexpected(fields.where(name) + " is required");

  return **number;
}

Parsed<std::optional<Millis>> whole_number(Fields& fields, std::string_view name, double limit) {
  auto number = fields.number(name);

  if (!number) return std::unexpected(number.error());

  if (!number->has_value()) return std::optional<Millis>();
  const double value = **number;

  if (value < 0 || value > limit || value != std::floor(value)) {
    return std::unexpected(std::format("{} must be a whole number from 0 to {}", fields.where(name),
                                       static_cast<long long>(limit)));
  }

  return std::optional<Millis>(static_cast<Millis>(value));
}

/** The first failure among results of any types, or an empty string. */
template <typename... Results>
std::string first_error(const Results&... results) {
  std::string error;

  const auto note = [&error](const auto& result) {
    if (error.empty() && !result) error = result.error();
  };

  (note(results), ...);

  return error;
}

Parsed<PointerStep::Action> parse_action(Fields& fields) {
  auto action = required_text(fields, "action");

  if (!action) return std::unexpected(action.error());

  if (*action == "down") return PointerStep::Action::kDown;

  if (*action == "up") return PointerStep::Action::kUp;

  if (*action == "tap") return PointerStep::Action::kTap;

  return std::unexpected(fields.where("action") + " must be down, up or tap");
}

Parsed<PointerStep> parse_pointer(Fields& fields) {
  PointerStep step;
  auto action = parse_action(fields);
  auto key = fields.text("key");
  auto x = fields.number("x");
  auto y = fields.number("y");
  auto expect = fields.text("expect_error");
  auto burst = whole_number(fields, "burst", 100000);

  if (const std::string error = first_error(action, key, x, y, expect, burst); !error.empty()) {
    return std::unexpected(error);
  }

  const bool has_point = x->has_value() || y->has_value();

  if (key->has_value() == has_point || x->has_value() != y->has_value()) {
    return std::unexpected(fields.where("key") +
                           ": a pointer step needs a key, or x and y together, not both");
  }

  step.action = *action;

  if (burst->has_value() && step.action != PointerStep::Action::kTap) {
    return std::unexpected(fields.where("burst") + " applies to tap only");
  }

  step.key = *key;
  step.expect_error = *expect;
  step.burst = burst->has_value() ? static_cast<std::uint32_t>(std::max<Millis>(**burst, 1)) : 1;

  if (x->has_value()) {
    step.at = Point{.x = static_cast<float>(**x), .y = static_cast<float>(**y)};
  }

  return step;
}

Parsed<WaitStep> parse_wait(Fields& fields) {
  auto ms = whole_number(fields, "ms", 86400000.0 * 365);
  auto idle = fields.boolean("idle");

  if (!ms) return std::unexpected(ms.error());

  if (!idle) return std::unexpected(idle.error());

  if (ms->has_value() == idle->has_value()) {
    return std::unexpected(fields.where("ms") + ": a wait step needs ms or idle, not both");
  }

  if (idle->has_value() && !**idle) {
    return std::unexpected(fields.where("idle") + " must be true");
  }

  return WaitStep{.ms = *ms, .idle = idle->has_value()};
}

Parsed<Rect> parse_rect(const Fields& outer, const json::Value& value, std::string_view name) {
  const auto* object = std::get_if<json::Object>(&value.data);

  if (object == nullptr) {
    return std::unexpected(outer.where(name) + " must be an object with x, y, width and height");
  }

  Fields fields(*object, 0);
  auto x = required_number(fields, "x");
  auto y = required_number(fields, "y");
  auto width = required_number(fields, "width");
  auto height = required_number(fields, "height");

  if (const auto done = fields.finish(); !done || !x || !y || !width || !height) {
    return std::unexpected(outer.where(name) +
                           " needs exactly x, y, width and height, all numbers");
  }

  return Rect{
      .x = static_cast<float>(*x),
      .y = static_cast<float>(*y),
      .width = static_cast<float>(*width),
      .height = static_cast<float>(*height),
  };
}

Parsed<std::variant<double, std::string>> parse_equals(Fields& fields) {
  const json::Value* value = fields.raw("equals");

  if (value == nullptr) return std::unexpected(fields.where("equals") + " is required with prop");

  if (const auto* number = std::get_if<double>(&value->data))
    return std::variant<double, std::string>(*number);

  if (const auto* text = std::get_if<std::string>(&value->data))
    return std::variant<double, std::string>(*text);

  return std::unexpected(fields.where("equals") + " must be a number or a string");
}

Parsed<RectCheck> parse_rect_check(const Fields& fields, const json::Value* rect,
                                   const json::Value* window_rect) {
  const bool window = window_rect != nullptr;
  auto parsed = parse_rect(fields, window ? *window_rect : *rect, window ? "window_rect" : "rect");

  if (!parsed) return std::unexpected(parsed.error());

  return RectCheck{.window = window, .rect = *parsed};
}

Parsed<PropCheck> parse_prop_check(Fields& fields, const std::string& name) {
  const tree::PropInfo* info = tree::find_prop(name);

  if (info == nullptr) return std::unexpected(fields.where("prop") + " names no prop");
  auto equals = parse_equals(fields);

  if (!equals) return std::unexpected(equals.error());

  return PropCheck{.info = info, .equals = *equals};
}

Parsed<AssertStep> finish_assert(Fields& fields, AssertStep step,
                                 const std::optional<std::string>& prop, const json::Value* rect,
                                 const json::Value* window_rect) {
  if (prop.has_value()) {
    auto check = parse_prop_check(fields, *prop);

    if (!check) return std::unexpected(check.error());
    step.check = *check;
  } else {
    auto check = parse_rect_check(fields, rect, window_rect);

    if (!check) return std::unexpected(check.error());
    step.check = *check;
  }

  return step;
}

Parsed<AssertStep> parse_assert(Fields& fields) {
  AssertStep step;
  auto key = required_text(fields, "key");
  auto prop = fields.text("prop");
  auto text = fields.text("text");
  auto tolerance = fields.number("tolerance");
  const json::Value* rect = fields.raw("rect");
  const json::Value* window_rect = fields.raw("window_rect");

  if (const std::string error = first_error(key, prop, text, tolerance); !error.empty()) {
    return std::unexpected(error);
  }

  step.key = *key;
  step.tolerance = std::max(tolerance->value_or(step.tolerance), 0.0);

  const int checks = static_cast<int>(rect != nullptr) + static_cast<int>(window_rect != nullptr) +
                     static_cast<int>(prop->has_value()) + static_cast<int>(text->has_value());

  if (checks != 1) {
    return std::unexpected(fields.where("key") +
                           ": an assert needs exactly one of rect, window_rect, prop or text");
  }

  if (text->has_value()) {
    step.check = TextCheck{.text = **text};

    return step;
  }

  return finish_assert(fields, std::move(step), *prop, rect, window_rect);
}

Parsed<std::filesystem::path> parse_path(Fields& fields) {
  auto path = required_text(fields, "path");

  if (!path) return std::unexpected(path.error());

  return std::filesystem::path(*path);
}

Parsed<Step> parse_path_body(Fields& fields, const std::string& name, Step step) {
  if (name != "snap" && name != "tree") {
    return std::unexpected(std::format(
        "--script step {}: unknown step \"{}\" (the steps are pointer, wait, snap, tree, assert)",
        step.number, name));
  }

  auto path = parse_path(fields);

  if (!path) return std::unexpected(path.error());

  if (name == "snap") {
    step.body = SnapStep{.path = *path};
  } else {
    step.body = TreeStep{.path = *path};
  }

  return step;
}

Parsed<Step> parse_body(Fields& fields, const std::string& name, Step step) {
  if (name == "pointer") {
    auto body = parse_pointer(fields);

    if (!body) return std::unexpected(body.error());
    step.body = *body;
  } else if (name == "wait") {
    auto body = parse_wait(fields);

    if (!body) return std::unexpected(body.error());
    step.body = *body;
  } else if (name == "assert") {
    auto body = parse_assert(fields);

    if (!body) return std::unexpected(body.error());
    step.body = *body;
  } else {
    return parse_path_body(fields, name, std::move(step));
  }

  return step;
}

Parsed<Step> parse_step(const json::Value& value, std::size_t number) {
  const auto* object = std::get_if<json::Object>(&value.data);

  if (object == nullptr) {
    return std::unexpected(std::format("--script step {}: a step must be an object", number));
  }

  Fields fields(*object, number);
  auto name = required_text(fields, "step");

  if (!name) return std::unexpected(name.error());
  auto step = parse_body(fields, *name, Step{.number = number});

  if (!step) return step;

  if (auto done = fields.finish(); !done) return std::unexpected(done.error());

  return step;
}

}  // namespace

std::expected<ParsedScript, std::string> load_script(const std::filesystem::path& path) {
  const std::ifstream in(path, std::ios::binary);

  if (!in) return std::unexpected("--script " + path.string() + ": cannot read the file");
  std::ostringstream text;

  text << in.rdbuf();
  auto parsed = json::parse(text.str());

  if (!parsed) {
    return std::unexpected(std::format("--script {}: line {}, column {}: {}", path.string(),
                                       parsed.error().line, parsed.error().column,
                                       parsed.error().message));
  }

  const auto* steps = std::get_if<json::Array>(&parsed->data);

  if (steps == nullptr) {
    return std::unexpected("--script " + path.string() + ": the file must be an array of steps");
  }

  ParsedScript script;

  for (const json::Value& value : *steps) {
    auto step = parse_step(value, script.steps.size() + 1);

    if (!step) return std::unexpected(step.error());
    script.steps.push_back(std::move(*step));
  }

  return script;
}

}  // namespace scx::detail
