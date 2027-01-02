#include "files.h"

#include <algorithm>
#include <string>
#include <system_error>
#include <type_traits>

#include "scx/core/planted.h"
#include "storage.h"

namespace scx::launch {

namespace {

bool is_digit(char letter) { return letter >= '0' && letter <= '9'; }

bool is_digit_or_letter(char letter) {
  return is_digit(letter) || (letter >= 'a' && letter <= 'z') || (letter >= 'A' && letter <= 'Z');
}

/** The file's name, with '?' for what is not ASCII. Converting a name that is no text throws. */
std::string plain_name(const std::filesystem::path& file) {
  // A char on macOS and a wchar_t on Windows, and the first has a sign.
  using Letter = std::make_unsigned_t<std::filesystem::path::value_type>;

  const std::filesystem::path name = file.filename();
  std::string text;

  for (const auto letter : name.native()) {
    const auto code = static_cast<Letter>(letter);

    text.push_back(code < 0x80 ? static_cast<char>(code) : '?');
  }

  return text;
}

/** Whether replace_file() makes such names: a storage name, a process id, '-', letters and digits.
 */
bool is_temporary(std::string_view name) {
  if (!name.ends_with(kTemporaryEnding)) return false;
  name.remove_suffix(kTemporaryEnding.size());
  const std::size_t dot = name.find('.');
  const std::size_t dash = name.find('-');

  if (dot == std::string_view::npos || dash == std::string_view::npos || dash < dot) return false;
  const std::string_view process = name.substr(dot + 1, dash - dot - 1);
  const std::string_view rest = name.substr(dash + 1);

  return std::ranges::contains(kStorageNames, name.substr(0, dot)) && !process.empty() &&
         std::ranges::all_of(process, is_digit) && !rest.empty() &&
         std::ranges::all_of(rest, is_digit_or_letter);
}

}  // namespace

std::vector<std::filesystem::path> leftovers_in(const std::filesystem::path& folder) {
  std::vector<std::filesystem::path> found;
  std::error_code error;

  for (std::filesystem::directory_iterator at(folder, error), end; !error && at != end;) {
    if (is_temporary(plain_name(at->path()))) found.push_back(at->path());
    at.increment(error);

    if (planted::active(planted::kLaunchCleanUpFails)) {
      error = std::make_error_code(std::errc::io_error);
    }
  }

  return found;
}

}  // namespace scx::launch
