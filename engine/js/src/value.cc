#include <utility>

#include "scx/js/runtime.h"

namespace scx::js {

Value Value::null() {
  Value value;

  value.data_.emplace<std::nullptr_t>(nullptr);

  return value;
}

Value Value::boolean(bool value) {
  Value result;

  result.data_.emplace<bool>(value);

  return result;
}

Value Value::number(double value) {
  Value result;

  result.data_.emplace<double>(value);

  return result;
}

Value Value::string(std::string value) {
  Value result;

  result.data_.emplace<std::string>(std::move(value));

  return result;
}

Value Value::object(Object value) {
  Value result;

  result.data_.emplace<Object>(std::move(value));

  return result;
}

std::optional<bool> Value::as_bool() const {
  if (const bool* value = std::get_if<bool>(&data_)) return *value;

  return std::nullopt;
}

std::optional<double> Value::as_number() const {
  if (const double* value = std::get_if<double>(&data_)) return *value;

  return std::nullopt;
}

const std::string* Value::as_string() const { return std::get_if<std::string>(&data_); }

Object Value::as_object() const {
  if (const Object* value = std::get_if<Object>(&data_)) return *value;

  return nullptr;
}

Result<Value> call_global(Runtime& runtime, std::string_view name, std::span<const Value> args) {
  auto function = runtime.get_property(runtime.global(), name);

  if (!function) return std::unexpected(std::move(function.error()));
  const Object callable = function->as_object();

  if (!callable) {
    return std::unexpected(
        Error{.message = "the global '" + std::string(name) + "' is not a function"});
  }

  return runtime.call(callable, args);
}

}  // namespace scx::js
