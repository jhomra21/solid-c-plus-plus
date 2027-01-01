#include "line_log.h"

#include <utility>

#include "scx/tree/dump.h"

namespace scx::services_model {

std::string LineLog::take() {
  std::string all = "[";

  for (const std::string& line : std::exchange(lines_, {})) {
    if (all.size() > 1) all += ',';
    all += line;
  }

  return all + "]";
}

LineLog::int_type LineLog::overflow(int_type letter) {
  if (traits_type::eq_int_type(letter, traits_type::eof())) return traits_type::not_eof(letter);

  if (traits_type::to_char_type(letter) != '\n') {
    line_ += traits_type::to_char_type(letter);

    return letter;
  }

  std::string line = std::exchange(line_, {});

  add(line.starts_with('{') ? std::move(line)
                            : R"({"type":"text","text":)" + tree::json_string(line) + "}");

  return letter;
}

}  // namespace scx::services_model
