#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "scx/text/paragraph.h"

namespace scx::edit {

/** Byte offsets in the text. */
struct Range {
  std::uint32_t anchor = 0;
  std::uint32_t focus = 0;
  text::Affinity affinity = text::Affinity::kDownstream;

  bool operator==(const Range&) const = default;
};

/** What made an edit. Edits in a row of one kind are one undo step; `kAlone` never joins. */
enum class EditKind : std::uint8_t {
  kAlone,
  kTyping,
  /** The selection the first preedit deletes, and the commit. */
  kComposition,
  kDeleteBackward,
  kDeleteForward,
  kDeleteWordBackward,
  kDeleteWordForward,
  kDeleteToLineStart,
  kDeleteToLineEnd,
  kDeleteToParagraphEnd,
};

/** `inserted` took the place of `removed` at the byte offset `at`. */
struct Edit {
  std::size_t at = 0;
  std::string_view removed;
  std::string_view inserted;
  EditKind kind = EditKind::kAlone;
};

struct Step {
  std::size_t at = 0;
  std::string removed;
  std::string inserted;
  Range before;
  Range after;
  EditKind kind = EditKind::kAlone;
};

/** The undo and redo steps of one field. */
class History {
 public:
  static constexpr std::size_t kMaxSteps = 128;
  /** Of removed and inserted text. The newest step is kept even when it alone is larger. */
  static constexpr std::size_t kMaxBytes = std::size_t{1} << 20U;

  /** Joins the edit to the newest step when that is open and of its kind, and drops what was
   * undone. */
  void record(const Edit& edit, const Range& before, const Range& after);

  /** The next edit starts a step. */
  void close() { open_ = false; }
  void clear();

  /** The step to take back or to do again, or nullptr. Valid until the next call. */
  const Step* undo();
  const Step* redo();

  /** True when the newest edit was typed and nothing closed its step. */
  bool is_typing() const;

  std::size_t steps() const { return steps_.size(); }
  std::size_t bytes() const { return bytes_; }

 private:
  bool joins(const Edit& edit) const;
  void join(const Edit& edit, const Range& after);
  void drop_undone();
  void drop_old();

  std::vector<Step> steps_;
  /** How many of the steps are done; the ones after it were undone. */
  std::size_t done_ = 0;
  std::size_t bytes_ = 0;
  bool open_ = false;
};

}  // namespace scx::edit
