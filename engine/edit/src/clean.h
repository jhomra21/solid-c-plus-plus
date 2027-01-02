#pragma once

#include <string>
#include <string_view>

namespace scx::edit {

/**
 * Text from outside as a field holds it: bytes that are not UTF-8 become U+FFFD, the way browsers
 * decode; CR LF, CR, NEL, LS and PS become LF, or one space in a single-line field; the other
 * controls of ASCII except tab are removed.
 */
std::string clean_text(std::string_view text, bool multiline);

}  // namespace scx::edit
