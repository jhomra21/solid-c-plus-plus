#include "scx/edit/bindings.h"

#include <algorithm>
#include <array>
#include <span>
#include <utility>

#include "commands.h"
#include "scx/core/keys.h"

namespace scx::edit {

namespace {

using keys::NamedKey;

struct Binding {
  std::uint32_t key = 0;
  std::uint8_t mods = 0;
  Command command = Command::kCancel;
  bool multiline_only = false;
};

constexpr bool kMultiline = true;

constexpr Binding row(char letter, std::uint8_t mods, Command command) {
  return {.key = static_cast<std::uint8_t>(letter), .mods = mods, .command = command};
}

constexpr Binding row(NamedKey key, std::uint8_t mods, Command command,
                      bool multiline_only = false) {
  return {
      .key = std::to_underlying(key),
      .mods = mods,
      .command = command,
      .multiline_only = multiline_only,
  };
}

#include "bindings.inc"

constexpr bool is_same_key(const Binding& one, const Binding& other) {
  return one.key == other.key && one.mods == other.mods;
}

/** No key has two rows, and none has one that Shift gives to a movement. */
constexpr bool is_unique(std::span<const Binding> bindings) {
  return std::ranges::all_of(bindings, [bindings](const Binding& one) {
    Binding shifted = one;

    if (is_move(one.command)) shifted.mods |= kShift;

    const auto same = [&one, &shifted](const Binding& other) {
      return is_same_key(one, other) || is_same_key(shifted, other);
    };

    return std::ranges::count_if(bindings, same) == 1;
  });
}

static_assert(is_unique(kMacBindings));

static_assert(is_unique(kWindowsBindings));

std::uint32_t lower(std::uint32_t key) { return key >= 'A' && key <= 'Z' ? key - 'A' + 'a' : key; }

std::optional<Command> find(std::span<const Binding> bindings, const KeyPress& press,
                            bool multiline) {
  const auto found = std::ranges::find_if(bindings, [&press, multiline](const Binding& binding) {
    return binding.key == press.key && binding.mods == press.mods &&
           (multiline || !binding.multiline_only);
  });

  if (found == bindings.end()) return std::nullopt;

  return found->command;
}

}  // namespace

std::optional<Command> command_for(const KeyPress& press, Platform platform, bool multiline) {
  const std::span<const Binding> bindings =
      platform == Platform::kMac ? std::span<const Binding>(kMacBindings) : kWindowsBindings;

  KeyPress wanted{.key = lower(press.key), .mods = press.mods};

  if (const auto exact = find(bindings, wanted, multiline)) return exact;

  if ((press.mods & kShift) == 0) return std::nullopt;
  wanted.mods = static_cast<std::uint8_t>(press.mods - kShift);
  const auto plain = find(bindings, wanted, multiline);

  if (!plain || !is_move(*plain)) return std::nullopt;

  return selecting(*plain);
}

}  // namespace scx::edit
