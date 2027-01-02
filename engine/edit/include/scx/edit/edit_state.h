#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "scx/edit/history.h"
#include "scx/text/limits.h"
#include "scx/text/paragraph.h"

/** The model of a text field: no tree, no platform, no GPU. See README.md for its rules. */
namespace scx::edit {

/** A part of a preedit the input method marks, in bytes of the preedit. */
struct Clause {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  /** The part being converted. */
  bool target = false;

  bool operator==(const Clause&) const = default;
};

/** Text the input method is still composing. It is never part of text(). */
struct Composition {
  std::string text;
  /** The byte offset in text() where it is shown. */
  std::uint32_t at = 0;
  /** The caret or selection inside the preedit, in order, at code points. */
  std::uint32_t sel_start = 0;
  std::uint32_t sel_end = 0;
  /** In order, apart and not empty. */
  std::vector<Clause> clauses;

  bool operator==(const Composition&) const = default;
};

/** What the input method says. Offsets of the preedit that make no sense are mended. */
struct ImeEvent {
  enum class Kind : std::uint8_t { kPreedit, kCommit, kCancel };

  Kind kind = Kind::kCommit;
  std::string text;
  std::uint32_t sel_start = 0;
  std::uint32_t sel_end = 0;
  /** One that is empty, out of order or inside a code point drops them all. */
  std::vector<Clause> clauses;
  /** Bytes of text() around the caret to replace instead of the selection; both 0 for none. */
  std::uint32_t replace_before = 0;
  std::uint32_t replace_after = 0;
};

/** The selecting commands are in the order of the moving ones. */
enum class Command : std::uint8_t {
  kMoveLeft,
  kMoveRight,
  kMoveWordLeft,
  kMoveWordRight,
  kMoveUp,
  kMoveDown,
  kMoveLineStart,
  kMoveLineEnd,
  kMoveParagraphStart,
  kMoveParagraphEnd,
  kMoveDocStart,
  kMoveDocEnd,
  kSelectLeft,
  kSelectRight,
  kSelectWordLeft,
  kSelectWordRight,
  kSelectUp,
  kSelectDown,
  kSelectLineStart,
  kSelectLineEnd,
  kSelectParagraphStart,
  kSelectParagraphEnd,
  kSelectDocStart,
  kSelectDocEnd,
  kSelectAll,
  kDeleteBackward,
  kDeleteForward,
  kDeleteWordBackward,
  kDeleteWordForward,
  kDeleteToLineStart,
  kDeleteToLineEnd,
  kDeleteToParagraphEnd,
  kInsertNewline,
  kInsertLineBreak,
  kInsertTab,
  kTranspose,
  /** The owner of the clipboard does these three: run() changes nothing. Copy and cut take
   * selected_text(); cut is then insert("", kPasted), and paste is insert(text, kPasted). */
  kCopy,
  kCut,
  kPaste,
  kUndo,
  kRedo,
  /** Drops the composition. */
  kCancel,
};

/** What can be laid out. */
inline constexpr std::uint32_t kMaxTextBytes{text::kMaxLayoutBytes};

/** A preedit is shown whole whatever the limits of the field, up to this. */
inline constexpr std::uint32_t kMaxPreeditBytes = 1U << 16U;

struct Limits {
  /** At most kMaxTextBytes; more counts as that. */
  std::uint32_t max_bytes = kMaxTextBytes;
  /** UTF-16 code units, as HTML's maxlength; 0 means no limit. */
  std::uint32_t max_utf16 = 0;
  bool multiline = false;
  bool read_only = false;
};

/** The goal column of a caret that has not moved up or down yet. */
inline constexpr std::int32_t kNoGoal = std::numeric_limits<std::int32_t>::min();

/** Movement that needs a layout. A caret outside the text or inside a cluster is mended. */
class Navigator {
 public:
  Navigator() = default;
  Navigator(const Navigator&) = delete;
  Navigator& operator=(const Navigator&) = delete;
  Navigator(Navigator&&) = delete;
  Navigator& operator=(Navigator&&) = delete;
  virtual ~Navigator() = default;

  /** The next place on the screen; `dx` is -1 for left or +1 for right. */
  virtual text::Caret visual(text::Caret from, int dx) const = 0;

  /** The line above (-1) or below (+1), at `*goal_x`, which it sets when it is kNoGoal. `from`
   * when there is no such line. */
  virtual text::Caret vertical(text::Caret from, int dy, std::int32_t* goal_x) const = 0;
  virtual text::Caret line_edge(text::Caret from, bool end) const = 0;

  /** The base direction of the paragraph. It decides which word and which end of a selection is on
   * the left. */
  virtual bool is_rtl(text::Caret at) const = 0;
};

/**
 * What a call changed. `text` is set for every edit, so whenever seq() rises, also when the call
 * took back what it put in. The engine sends an `input` event for it, except after set_value and
 * set_limits: an edit the app does not hear of would make its next value a stale one. Only ime()
 * starts or changes a composition, so `composition` from any other call means that it ended here
 * and the input method has to be told.
 */
struct Change {
  bool text = false;
  bool selection = false;
  bool composition = false;
};

/** Cut and paste are undo steps of their own; typed text joins the text typed before it. */
enum class Origin : std::uint8_t { kTyped, kPasted };

class EditState {
 public:
  /** `seq` is where seq() starts. */
  explicit EditState(const Limits& limits, std::uint32_t seq = 0);

  /** Valid UTF-8. The view lives until the next call that can change the text. */
  std::string_view text() const { return text_; }
  /** At cluster boundaries of text(). */
  Range selection() const { return selection_; }
  const Composition* composition() const { return composition_ ? &*composition_ : nullptr; }
  /** One more for each change the user made to text(). It wraps around. */
  std::uint32_t seq() const { return seq_; }
  const History& history() const { return history_; }
  /** The length of text() in UTF-16 code units, kept and not counted. */
  std::size_t utf16_size() const { return units_; }
  std::string_view selected_text() const;

  /** A command the field does not take changes nothing: an edit of a read-only one, and in a
   * single-line one Up, Down, a line break or a tab. */
  Change run(Command command, const Navigator& navigator);

  /** Replaces the selection. Text of which nothing is left or fits changes nothing; an empty paste
   * deletes the selection. `utf8` may be a view of this field's own text(), selected_text() or
   * composition()->text: it is read as it was at the call. */
  Change insert(std::string_view utf8, Origin origin = Origin::kTyped);
  Change ime(const ImeEvent& event);

  /** During a composition the offsets are those of text() before this call, which finishes it. */
  Change set_selection(std::uint32_t anchor, std::uint32_t focus,
                       text::Affinity affinity = text::Affinity::kDownstream);

  /** The app's value, written when it had handled the input events up to `app_seq`. `utf8` may be a
   * view of this field's own text too. */
  Change set_value(std::string_view utf8, std::uint32_t app_seq);

  /** Losing the focus finishes the composition and ends the undo step. Without it a new value puts
   * the caret at the end. A state starts without it. */
  Change set_focused(bool focused);

  /** Commits the preedit as it is shown. */
  Change finish_composition();
  Change cancel_composition();

  /** Text that is over a new limit stays and cannot grow. A limit that got tighter clears the undo
   * history, which could bring back more than it allows. */
  Change set_limits(const Limits& limits);

 private:
  /** Byte offsets, in order. */
  struct Span {
    std::size_t start = 0;
    std::size_t end = 0;
  };

  /** What a call compares with at its end. */
  struct Mark {
    Range selection;
    std::uint64_t texts = 0;
    std::uint64_t compositions = 0;
  };

  Mark mark() const {
    return {.selection = selection_, .texts = texts_, .compositions = compositions_};
  }
  Change since(const Mark& mark) const;
  bool takes(Command command) const;

  Span selected() const;
  text::Caret focus() const {
    return {.offset = selection_.focus, .affinity = selection_.affinity};
  }
  /** The nearest caret the text has at or before this one. */
  text::Caret mend(text::Caret caret) const;
  std::size_t boundary_from(std::size_t offset) const;

  void select(const Range& next);
  void move(Command command, bool extend, const Navigator& navigator);
  text::Caret sideways(bool right, bool collapse, const Navigator& navigator) const;
  /** The start or the end of the selection. */
  text::Caret edge(bool end) const;
  text::Caret vertically(bool down, bool collapse, const Navigator& navigator);
  text::Caret target_of(Command command, const Navigator& navigator) const;
  text::Caret by_word(bool right, const Navigator& navigator) const;
  /** The next places a word step stops at. A word can end inside a cluster (a flag after a letter
   * of another flag with a mark), and then the step goes on to the cluster's edge. */
  std::size_t word_before() const;
  std::size_t word_after() const;
  std::size_t paragraph_start() const;
  std::size_t paragraph_end() const;

  void edit_with(Command command, const Navigator& navigator);
  void erase(Command command, const Navigator& navigator);
  Span erased_by(Command command, const Navigator& navigator) const;
  Span to_line_start(const Navigator& navigator) const;
  Span to_end(std::size_t edge) const;
  std::size_t backspace_start() const;
  std::size_t delete_end() const;
  void transpose();
  void undo();
  void redo();
  /** Puts one text of a step in the place of the other. */
  void put_back(std::size_t at, std::string_view from, std::string_view to, const Range& selection);

  void put(std::string_view utf8, Origin origin);
  /** An edit of the user. */
  void edit(const Span& span, std::string_view inserted, EditKind kind);
  void replace(const Span& span, std::string_view inserted);
  /** Cuts `text` to what the field can take in the place of `span`. */
  void fit(std::string& text, const Span& span) const;

  Span ime_span(const ImeEvent& event) const;
  void preedit(const ImeEvent& event);
  void commit(const ImeEvent& event);
  void finish();
  void drop_composition();
  void set_text(std::string_view value);

  std::string text_;
  Range selection_;
  std::optional<Composition> composition_;
  History history_;
  Limits limits_;
  std::size_t units_ = 0;
  std::uint64_t texts_ = 0;
  std::uint64_t compositions_ = 0;
  std::uint32_t seq_ = 0;
  std::int32_t goal_x_ = kNoGoal;
  bool focused_ = false;
};

}  // namespace scx::edit
