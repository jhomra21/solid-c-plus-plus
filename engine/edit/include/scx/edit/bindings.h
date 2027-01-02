#pragma once

#include <cstdint>
#include <optional>

#include "scx/edit/edit_state.h"

namespace scx::edit {

inline constexpr std::uint8_t kShift = 1;
inline constexpr std::uint8_t kCtrl = 2;
inline constexpr std::uint8_t kAlt = 4;

/** Command on macOS, the Windows key on Windows. */
inline constexpr std::uint8_t kMeta = 8;

/** Whose list of bindings. In a browser it is that of the system under it. */
enum class Platform : std::uint8_t { kMac, kWindows };

struct KeyPress {
  /** A Unicode scalar with Shift and Caps Lock applied, or a keys::NamedKey. */
  std::uint32_t key = 0;
  std::uint8_t mods = 0;
};

/** The command of a key in a text field, or none: then the key is the app's. Enter, Up and Down are
 * bound in multi-line fields only, and Tab never. The rows are in src/bindings.inc. */
std::optional<Command> command_for(const KeyPress& press, Platform platform, bool multiline);

}  // namespace scx::edit
