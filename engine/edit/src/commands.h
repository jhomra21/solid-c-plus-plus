#pragma once

#include <cstdint>
#include <utility>

#include "scx/edit/edit_state.h"

namespace scx::edit {

constexpr bool is_move(Command command) { return command <= Command::kMoveDocEnd; }

constexpr bool is_select(Command command) {
  return command >= Command::kSelectLeft && command <= Command::kSelectDocEnd;
}

constexpr bool is_clipboard(Command command) {
  return command >= Command::kCopy && command <= Command::kPaste;
}

constexpr bool is_edit(Command command) {
  return (command >= Command::kDeleteBackward && command <= Command::kTranspose) ||
         command == Command::kUndo || command == Command::kRedo;
}

/** A single-line field leaves these to the app. */
constexpr bool is_for_lines(Command command) {
  switch (command) {
    case Command::kMoveUp:
    case Command::kMoveDown:
    case Command::kSelectUp:
    case Command::kSelectDown:
    case Command::kInsertNewline:
    case Command::kInsertLineBreak:
    case Command::kInsertTab:
      return true;
    default:
      return false;
  }
}

inline constexpr std::uint8_t kFirstSelect = std::to_underlying(Command::kSelectLeft);

static_assert(std::to_underlying(Command::kSelectDocEnd) ==
                  std::to_underlying(Command::kMoveDocEnd) + kFirstSelect,
              "the selecting commands follow the moving ones in the same order");

/** The command that selects where `move` moves. */
constexpr Command selecting(Command move) {
  return static_cast<Command>(std::to_underlying(move) + kFirstSelect);
}

/** The command that moves where `select` selects. */
constexpr Command moving(Command select) {
  return static_cast<Command>(std::to_underlying(select) - kFirstSelect);
}

}  // namespace scx::edit
