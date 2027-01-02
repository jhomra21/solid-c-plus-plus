#include "reader.h"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <limits>
#include <system_error>

#include "scx/core/nth.h"

namespace scx::edit_cli {

const json::Value* Reader::find(std::string_view key) {
  read_.emplace_back(key);

  return json::member(*from_, key);
}

void Reader::fail(std::string_view key, std::string_view wanted) {
  if (error_.empty()) error_ = std::string(key) + " has to be " + std::string(wanted);
}

std::string Reader::text(std::string_view key) {
  const json::Value* value = find(key);

  if (value == nullptr) return {};

  if (const auto* found = std::get_if<std::string>(&value->data); found != nullptr) return *found;
  fail(key, "a string");

  return {};
}

bool Reader::flag(std::string_view key) {
  const json::Value* value = find(key);

  if (value == nullptr) return false;

  if (const auto* found = std::get_if<bool>(&value->data); found != nullptr) return *found;
  fail(key, "true or false");

  return false;
}

std::uint32_t Reader::whole(std::string_view key, const json::Value& value) {
  const auto* found = std::get_if<double>(&value.data);

  if (found == nullptr || *found < 0 || *found != std::floor(*found) ||
      *found > std::numeric_limits<std::uint32_t>::max()) {
    fail(key, "a whole number of 32 bits");

    return 0;
  }

  return static_cast<std::uint32_t>(*found);
}

std::uint32_t Reader::number(std::string_view key, std::uint32_t otherwise) {
  const json::Value* value = find(key);

  return value == nullptr ? otherwise : whole(key, *value);
}

std::string Reader::bytes(std::string_view key) {
  constexpr int kHexadecimal = 16;
  const std::string digits = text(key);
  std::string made;

  if (digits.size() % 2 != 0) fail(key, "pairs of hexadecimal digits");

  for (std::size_t at = 0; at + 1 < digits.size(); at += 2) {
    const std::string pair = digits.substr(at, 2);
    std::uint8_t byte = 0;

    const auto [end, problem] =
        std::from_chars(pair.data(), pair.data() + pair.size(), byte, kHexadecimal);

    if (problem != std::errc{} || end != pair.data() + pair.size()) {
      fail(key, "pairs of hexadecimal digits");
    }

    made += static_cast<char>(byte);
  }

  return made;
}

std::vector<edit::Clause> Reader::clauses(std::string_view key) {
  constexpr std::size_t kParts = 3;
  const json::Value* value = find(key);

  if (value == nullptr) return {};
  const auto* list = std::get_if<json::Array>(&value->data);
  std::vector<edit::Clause> made;

  if (list == nullptr) {
    fail(key, "a list of [start, end, target]");

    return made;
  }

  for (const json::Value& item : *list) {
    const auto* parts = std::get_if<json::Array>(&item.data);

    if (parts == nullptr || parts->size() != kParts) {
      fail(key, "a list of [start, end, target]");

      return made;
    }

    made.push_back({
        .start = whole(key, nth(*parts, 0)),
        .end = whole(key, nth(*parts, 1)),
        .target = whole(key, nth(*parts, 2)) != 0,
    });
  }

  return made;
}

std::string Reader::problem() const {
  if (!error_.empty()) return error_;
  const auto* members = std::get_if<json::Object>(&from_->data);

  if (members == nullptr) return "an operation has to be an object";

  for (const json::Member& member : *members) {
    if (std::ranges::find(read_, member.key) == read_.end()) {
      return "this operation has no member " + member.key;
    }
  }

  return {};
}

}  // namespace scx::edit_cli
