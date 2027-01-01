#pragma once

#include <string_view>

namespace scx {

/** True when `text` is well-formed UTF-8 (no overlong forms, no surrogates). */
bool is_valid_utf8(std::string_view text);

}  // namespace scx
