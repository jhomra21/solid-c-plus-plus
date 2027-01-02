#include "scx/edit/edit_state.h"

#include <algorithm>
#include <array>
#include <ranges>
#include <span>
#include <utility>

#include "clean.h"
#include "commands.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/text/segment.h"

namespace scx::edit {

namespace {

using text::Affinity;
using text::Caret;

std::uint32_t narrow(std::size_t offset) { return static_cast<std::uint32_t>(offset); }

Caret caret_at(std::size_t offset) { return {.offset = narrow(offset)}; }

Range collapsed(std::size_t offset) { return {.anchor = narrow(offset), .focus = narrow(offset)}; }

bool is_inside_code_point(std::string_view text, std::size_t offset) {
  constexpr unsigned kTop = 0xC0;
  constexpr unsigned kContinuation = 0x80;

  return offset < text.size() &&
         (static_cast<unsigned char>(nth(text, offset)) & kTop) == kContinuation;
}

/** The start of the code point `offset` is in, or the end of the text. */
std::size_t code_point_at(std::string_view text, std::size_t offset) {
  std::size_t at = std::min(offset, text.size());

  while (is_inside_code_point(text, at)) --at;

  return at;
}

std::size_t code_point_from(std::string_view text, std::size_t offset) {
  std::size_t at = std::min(offset, text.size());

  while (is_inside_code_point(text, at)) ++at;

  return at;
}

/** Cuts at the last cluster boundary that is not after `size`. */
void cut(std::string& text, std::size_t size) {
  if (size >= text.size()) return;
  text.resize(text::is_grapheme_boundary(text, size) ? size : text::prev_grapheme(text, size));
}

/** From `first` up to and without `end`, in UTF-8, which sorts as its code points do. */
struct Points {
  std::string_view first;
  std::string_view end;
};

/** What makes a cluster one that Backspace takes whole: the variation selectors, the keycap's frame
 * and everything from U+1F000 on. No script with marks is up there, but the other selectors are
 * (U+E0100 to U+E01EF). */
constexpr auto kWhole = std::to_array<Points>({
    {.first = "\xE1\xA0\x8B", .end = "\xE1\xA0\x8E"},  // U+180B to U+180D
    {.first = "\xE1\xA0\x8F", .end = "\xE1\xA0\x90"},  // U+180F
    {.first = "\xE2\x83\xA3", .end = "\xE2\x83\xA4"},  // U+20E3
    {.first = "\xEF\xB8\x80", .end = "\xEF\xB8\x90"},  // U+FE00 to U+FE0F
    {.first = "\xF0\x9F\x80\x80", .end = "\xF5"},
});

/** Emoji, flags, keycaps and variation sequences. */
bool is_symbol(std::string_view cluster) {
  for (std::size_t at = 0; at < cluster.size(); ++at) {
    if (is_inside_code_point(cluster, at)) continue;
    const std::string_view rest = cluster.substr(at);

    // string_view compares bytes without a sign.
    if (std::ranges::any_of(kWhole, [rest](const Points& points) {
          return rest >= points.first && rest < points.end;
        })) {
      return true;
    }
  }

  return false;
}

bool is_older(std::uint32_t seq, std::uint32_t than) {
  constexpr std::uint32_t kHalf = 1U << 31U;
  const std::uint32_t distance = than - seq;

  // Half of the numbers are behind and half ahead, so it holds when they wrap around.
  return distance != 0 && distance < kHalf;
}

/** Empty when one of them is wrong: half of the marks would be worse than none. */
std::vector<Clause> checked(const std::vector<Clause>& clauses, std::string_view text) {
  std::uint32_t after = 0;

  for (const Clause& clause : clauses) {
    const bool ordered = clause.start >= after && clause.start < clause.end;

    if (!ordered || clause.end > text.size() || is_inside_code_point(text, clause.start) ||
        is_inside_code_point(text, clause.end)) {
      return {};
    }

    after = clause.end;
  }

  return clauses;
}

constexpr auto kDeletions = std::to_array<std::pair<Command, EditKind>>({
    {Command::kDeleteBackward, EditKind::kDeleteBackward},
    {Command::kDeleteForward, EditKind::kDeleteForward},
    {Command::kDeleteWordBackward, EditKind::kDeleteWordBackward},
    {Command::kDeleteWordForward, EditKind::kDeleteWordForward},
    {Command::kDeleteToLineStart, EditKind::kDeleteToLineStart},
    {Command::kDeleteToLineEnd, EditKind::kDeleteToLineEnd},
    {Command::kDeleteToParagraphEnd, EditKind::kDeleteToParagraphEnd},
});

/** kAlone for a command that is no deletion. */
EditKind deletion_of(Command command) {
  const std::span deletions(kDeletions);
  const auto found = std::ranges::find(deletions, command, &std::pair<Command, EditKind>::first);

  return found == deletions.end() ? EditKind::kAlone : found->second;
}

Limits capped(Limits limits) {
  limits.max_bytes = std::min(limits.max_bytes, kMaxTextBytes);

  return limits;
}

bool is_tighter(const Limits& next, const Limits& than) {
  const bool units =
      next.max_utf16 != 0 && (than.max_utf16 == 0 || next.max_utf16 < than.max_utf16);

  return units || next.max_bytes < than.max_bytes || (than.multiline && !next.multiline);
}

/** The part of two texts that differs: [start, before) of the first became [start, after) of the
 * second. At code points. */
struct Difference {
  std::size_t start = 0;
  std::size_t before = 0;
  std::size_t after = 0;
};

Difference difference(std::string_view before, std::string_view after) {
  const auto ahead = std::ranges::mismatch(before, after);

  const std::size_t start =
      code_point_at(before, static_cast<std::size_t>(ahead.in1 - before.begin()));

  const std::string_view rest_before = before.substr(start);
  const std::string_view rest_after = after.substr(start);

  const auto backwards = rest_before | std::views::reverse;
  const auto behind = std::ranges::mismatch(backwards, rest_after | std::views::reverse);
  const auto same = static_cast<std::size_t>(behind.in1 - backwards.begin());
  const std::size_t end = code_point_from(before, before.size() - same);

  return {.start = start, .before = end, .after = after.size() - (before.size() - end)};
}

/** Where an offset of the first text is in the second. */
std::size_t moved(std::size_t offset, const Difference& change) {
  if (offset >= change.before) return change.after + (offset - change.before);

  return offset <= change.start ? offset : change.after;
}

}  // namespace

EditState::EditState(const Limits& limits, std::uint32_t seq)
    : limits_(capped(limits)), seq_(seq) {}

Change EditState::since(const Mark& mark) const {
  return {
      .text = texts_ != mark.texts,
      .selection = selection_ != mark.selection,
      .composition = compositions_ != mark.compositions,
  };
}

EditState::Span EditState::selected() const {
  return {
      .start = std::min(selection_.anchor, selection_.focus),
      .end = std::max(selection_.anchor, selection_.focus),
  };
}

std::string_view EditState::selected_text() const {
  const Span span = selected();

  return std::string_view(text_).substr(span.start, span.end - span.start);
}

Caret EditState::mend(Caret caret) const {
  caret.offset = std::min(caret.offset, narrow(text_.size()));

  if (text::is_grapheme_boundary(text_, caret.offset)) return caret;

  return caret_at(text::prev_grapheme(text_, caret.offset));
}

std::size_t EditState::boundary_from(std::size_t offset) const {
  return text::is_grapheme_boundary(text_, offset) ? offset : text::next_grapheme(text_, offset);
}

void EditState::select(const Range& next) {
  if (next == selection_) return;
  selection_ = next;
  history_.close();
}

bool EditState::takes(Command command) const {
  if (is_clipboard(command) || (limits_.read_only && is_edit(command))) return false;

  return limits_.multiline || !is_for_lines(command);
}

Change EditState::run(Command command, const Navigator& navigator) {
  if (!takes(command)) return {};
  const Mark before = mark();

  if (command == Command::kCancel || command == Command::kUndo || command == Command::kRedo) {
    drop_composition();
  } else {
    finish();
  }

  if (is_move(command)) {
    move(command, false, navigator);
  } else if (is_select(command)) {
    move(moving(command), true, navigator);
  } else {
    goal_x_ = kNoGoal;
    edit_with(command, navigator);
  }

  return since(before);
}

void EditState::move(Command command, bool extend, const Navigator& navigator) {
  const bool collapse = !extend && selection_.anchor != selection_.focus;
  const bool is_vertical = command == Command::kMoveUp || command == Command::kMoveDown;
  Caret next;

  if (!is_vertical) goal_x_ = kNoGoal;

  if (is_vertical) {
    next = vertically(command == Command::kMoveDown, collapse, navigator);
  } else if (command == Command::kMoveLeft || command == Command::kMoveRight) {
    next = sideways(command == Command::kMoveRight, collapse, navigator);
  } else {
    next = target_of(command, navigator);
  }

  next = mend(next);
  select({
      .anchor = extend ? selection_.anchor : next.offset,
      .focus = next.offset,
      .affinity = next.affinity,
  });
}

Caret EditState::sideways(bool right, bool collapse, const Navigator& navigator) const {
  if (!collapse) return navigator.visual(focus(), right ? 1 : -1);

  return edge(right != navigator.is_rtl(focus()));
}

/** Where the edge is the focus, its affinity says on which line it is. */
Caret EditState::edge(bool end) const {
  const Span span = selected();
  const std::size_t at = end ? span.end : span.start;

  return at == selection_.focus ? focus() : caret_at(at);
}

Caret EditState::vertically(bool down, bool collapse, const Navigator& navigator) {
  const Caret from = collapse ? edge(down) : focus();
  const Caret next = navigator.vertical(from, down ? 1 : -1, &goal_x_);

  if (next != from) return next;

  return caret_at(down ? text_.size() : 0);
}

Caret EditState::target_of(Command command, const Navigator& navigator) const {
  switch (command) {
    case Command::kMoveWordLeft:
      return by_word(false, navigator);
    case Command::kMoveWordRight:
      return by_word(true, navigator);
    case Command::kMoveLineStart:
      return navigator.line_edge(focus(), false);
    case Command::kMoveLineEnd:
      return navigator.line_edge(focus(), true);
    case Command::kMoveParagraphStart:
      return caret_at(paragraph_start());
    case Command::kMoveParagraphEnd:
      return caret_at(paragraph_end());
    case Command::kMoveDocEnd:
      return caret_at(text_.size());
    default:
      return {};
  }
}

Caret EditState::by_word(bool right, const Navigator& navigator) const {
  return caret_at(right == navigator.is_rtl(focus()) ? word_before() : word_after());
}

std::size_t EditState::word_before() const {
  return mend(caret_at(text::prev_word(text_, selection_.focus))).offset;
}

std::size_t EditState::word_after() const {
  return boundary_from(text::next_word(text_, selection_.focus));
}

std::size_t EditState::paragraph_start() const {
  if (selection_.focus == 0) return 0;
  const std::size_t found = text_.rfind('\n', selection_.focus - 1);

  return found == std::string::npos ? 0 : found + 1;
}

std::size_t EditState::paragraph_end() const {
  return std::min(text_.find('\n', selection_.focus), text_.size());
}

void EditState::edit_with(Command command, const Navigator& navigator) {
  switch (command) {
    case Command::kSelectAll:
      select({.anchor = 0, .focus = narrow(text_.size())});
      break;
    case Command::kInsertNewline:
    case Command::kInsertLineBreak:
      put("\n", Origin::kTyped);
      break;
    case Command::kInsertTab:
      put("\t", Origin::kTyped);
      break;
    case Command::kTranspose:
      transpose();
      break;
    case Command::kUndo:
      undo();
      break;
    case Command::kRedo:
      redo();
      break;
    default:
      erase(command, navigator);
  }
}

void EditState::erase(Command command, const Navigator& navigator) {
  const EditKind kind = deletion_of(command);

  if (kind == EditKind::kAlone) return;

  if (const Span span = selected(); span.start != span.end) {
    edit(span, "", EditKind::kAlone);

    return;
  }

  const Span span = erased_by(command, navigator);

  if (span.start < span.end) edit(span, "", kind);
}

EditState::Span EditState::erased_by(Command command, const Navigator& navigator) const {
  const std::size_t at = selection_.focus;

  switch (command) {
    case Command::kDeleteBackward:
      return {.start = backspace_start(), .end = at};
    case Command::kDeleteForward:
      return {.start = at, .end = delete_end()};
    case Command::kDeleteWordBackward:
      return {.start = word_before(), .end = at};
    case Command::kDeleteWordForward:
      return {.start = at, .end = word_after()};
    case Command::kDeleteToLineStart:
      return to_line_start(navigator);
    case Command::kDeleteToLineEnd:
      return to_end(mend(navigator.line_edge(focus(), true)).offset);
    default:
      return to_end(paragraph_end());
  }
}

/** At the start of a line the break before it goes. */
EditState::Span EditState::to_line_start(const Navigator& navigator) const {
  const std::size_t at = selection_.focus;
  const std::size_t edge = mend(navigator.line_edge(focus(), false)).offset;
  const bool after_break = at > 0 && nth(text_, at - 1) == '\n';

  return {.start = edge == at && after_break ? at - 1 : edge, .end = at};
}

/** To the edge, or the break after it when the caret is there already. */
EditState::Span EditState::to_end(std::size_t edge) const {
  const std::size_t at = selection_.focus;
  const bool before_break = at < text_.size() && nth(text_, at) == '\n';

  return {.start = at, .end = edge == at && before_break ? at + 1 : edge};
}

std::size_t EditState::backspace_start() const {
  const std::size_t at = selection_.focus;
  const std::size_t start = text::prev_grapheme(text_, at);

  if (at == 0 || !history_.is_typing()) return start;

  // A mark typed wrong is taken back alone.
  return is_symbol(std::string_view(text_).substr(start, at - start))
             ? start
             : code_point_at(text_, at - 1);
}

std::size_t EditState::delete_end() const {
  const std::size_t end = text::next_grapheme(text_, selection_.focus);

  return planted::active(planted::kDeleteForwardOffByOne) ? text::next_grapheme(text_, end) : end;
}

/** Swaps the clusters on the two sides of the caret, or the last two at the end of a line. */
void EditState::transpose() {
  if (selection_.anchor != selection_.focus) return;
  const std::size_t at = selection_.focus;
  const bool at_end = at == text_.size() || nth(text_, at) == '\n';
  const std::size_t middle = at_end ? text::prev_grapheme(text_, at) : at;
  const std::size_t end = at_end ? at : text::next_grapheme(text_, at);
  const std::size_t start = text::prev_grapheme(text_, middle);
  const std::string_view both = std::string_view(text_).substr(start, end - start);

  if (start == middle || both.contains('\n')) return;
  std::string swapped(both.substr(middle - start));

  swapped += both.substr(0, middle - start);
  edit({.start = start, .end = end}, swapped, EditKind::kAlone);
}

void EditState::undo() {
  if (const Step* step = history_.undo(); step != nullptr) {
    put_back(step->at, step->inserted, step->removed, step->before);
  }
}

void EditState::redo() {
  if (const Step* step = history_.redo(); step != nullptr) {
    put_back(step->at, step->removed, step->inserted, step->after);
  }
}

void EditState::put_back(std::size_t at, std::string_view from, std::string_view to,
                         const Range& selection) {
  // "ab" selected and typed again letter by letter is a step that leaves the text as it was.
  if (from != to) {
    replace({.start = at, .end = at + from.size()}, to);
    ++seq_;
  }

  selection_ = selection;
}

void EditState::replace(const Span& span, std::string_view inserted) {
  const std::size_t size = span.end - span.start;

  units_ -= text::utf16_length(std::string_view(text_).substr(span.start, size));
  units_ += text::utf16_length(inserted);
  text_.replace(span.start, size, inserted);
  ++texts_;
  goal_x_ = kNoGoal;
}

void EditState::edit(const Span& span, std::string_view inserted, EditKind kind) {
  const Range before = selection_;
  const std::string removed = text_.substr(span.start, span.end - span.start);

  if (removed == inserted) {
    goal_x_ = kNoGoal;
    select(collapsed(boundary_from(span.end)));

    return;
  }

  replace(span, inserted);
  selection_ = collapsed(boundary_from(span.start + inserted.size()));
  history_.record({.at = span.start, .removed = removed, .inserted = inserted, .kind = kind},
                  before, selection_);
  ++seq_;
}

void EditState::fit(std::string& text, const Span& span) const {
  const std::string_view gone = std::string_view(text_).substr(span.start, span.end - span.start);
  const std::size_t bytes = text_.size() - gone.size();

  cut(text, limits_.max_bytes - std::min<std::size_t>(bytes, limits_.max_bytes));

  if (limits_.max_utf16 == 0) return;
  const std::size_t units = units_ - text::utf16_length(gone);
  const std::size_t room = limits_.max_utf16 - std::min<std::size_t>(units, limits_.max_utf16);

  cut(text,
      planted::active(planted::kMaxLengthCountsBytes) ? room : text::utf16_to_byte(text, room));
}

void EditState::put(std::string_view utf8, Origin origin) {
  const Span span = selected();
  const bool is_paste = origin == Origin::kPasted;

  if (utf8.empty()) {
    if (is_paste && span.start != span.end) edit(span, "", EditKind::kAlone);

    return;
  }

  const bool keeps = is_paste && planted::active(planted::kPasteKeepsNewlineSingleLine);
  std::string text = clean_text(utf8, limits_.multiline || keeps);

  fit(text, span);

  if (!text.empty()) edit(span, text, is_paste ? EditKind::kAlone : EditKind::kTyping);
}

Change EditState::insert(std::string_view utf8, Origin origin) {
  if (limits_.read_only) return {};
  const Mark before = mark();
  std::string kept;

  // `utf8` may be a view of what finish() frees or changes.
  if (composition_) {
    kept = utf8;
    utf8 = kept;
    finish();
  }

  put(utf8, origin);

  return since(before);
}

Change EditState::set_selection(std::uint32_t anchor, std::uint32_t focus, Affinity affinity) {
  const Mark before = mark();

  if (composition_) {
    const std::uint32_t at = composition_->at;
    const std::uint32_t size = narrow(text_.size());

    finish();
    const std::uint32_t grown = narrow(text_.size()) - size;

    const auto after = [at, size, grown](std::uint32_t offset) {
      const std::uint32_t inside = std::min(offset, size);

      return inside > at ? inside + grown : inside;
    };

    anchor = after(anchor);
    focus = after(focus);
  }

  const Caret end = mend({.offset = focus, .affinity = affinity});

  goal_x_ = kNoGoal;
  select(
      {.anchor = mend({.offset = anchor}).offset, .focus = end.offset, .affinity = end.affinity});

  return since(before);
}

void EditState::drop_composition() {
  if (!composition_) return;
  composition_.reset();
  ++compositions_;
  history_.close();
}

void EditState::finish() {
  if (composition_) commit({.text = composition_->text});
}

/** What the event replaces: the range it names, else the place of the preedit, else the
 * selection. */
EditState::Span EditState::ime_span(const ImeEvent& event) const {
  const std::size_t at = composition_ ? composition_->at : selection_.focus;

  if (event.replace_before != 0 || event.replace_after != 0) {
    const std::size_t before = std::min<std::size_t>(event.replace_before, at);
    const std::size_t after = std::min<std::size_t>(event.replace_after, text_.size() - at);

    return {.start = code_point_at(text_, at - before), .end = code_point_from(text_, at + after)};
  }

  return composition_ ? Span{.start = at, .end = at} : selected();
}

void EditState::preedit(const ImeEvent& event) {
  std::string clean = clean_text(event.text, limits_.multiline);

  cut(clean, kMaxPreeditBytes);

  if (clean.empty()) {
    drop_composition();

    return;
  }

  // Not `clean` itself, which has room for all that was sent.
  Composition next{.text = std::string(std::string_view(clean))};
  const Span span = ime_span(event);

  if (!composition_) history_.close();

  if (span.start != span.end) edit(span, "", EditKind::kComposition);

  if (planted::active(planted::kImePreeditLeaks)) {
    replace({.start = span.start, .end = span.start}, next.text);
  }

  next.at = narrow(span.start);

  // The offsets are of the text the input method sent.
  if (next.text == event.text) {
    next.sel_start = narrow(code_point_at(next.text, std::min(event.sel_start, event.sel_end)));
    next.sel_end = narrow(code_point_at(next.text, std::max(event.sel_start, event.sel_end)));
    next.clauses = checked(event.clauses, next.text);
  } else {
    next.sel_start = narrow(next.text.size());
    next.sel_end = next.sel_start;
  }

  if (composition_ == next) return;
  composition_ = std::move(next);
  ++compositions_;
}

void EditState::commit(const ImeEvent& event) {
  const Span span = ime_span(event);

  const bool is_deletion =
      event.text.empty() && (event.replace_before != 0 || event.replace_after != 0);

  std::string text = clean_text(event.text, limits_.multiline);

  fit(text, span);

  if (composition_) {
    composition_.reset();
    ++compositions_;
  } else {
    history_.close();
  }

  if (!text.empty() || is_deletion) edit(span, text, EditKind::kComposition);
  history_.close();
}

Change EditState::ime(const ImeEvent& event) {
  if (limits_.read_only) return {};
  const Mark before = mark();

  switch (event.kind) {
    case ImeEvent::Kind::kPreedit:
      preedit(event);
      break;
    case ImeEvent::Kind::kCommit:
      commit(event);
      break;
    case ImeEvent::Kind::kCancel:
      drop_composition();
      break;
  }

  return since(before);
}

Change EditState::finish_composition() {
  const Mark before = mark();

  finish();

  return since(before);
}

Change EditState::cancel_composition() {
  const Mark before = mark();

  drop_composition();

  return since(before);
}

void EditState::set_text(std::string_view value) {
  const Difference change = difference(text_, value);

  replace({.start = change.start, .end = change.before},
          value.substr(change.start, change.after - change.start));
  history_.clear();

  if (!focused_) {
    selection_ = collapsed(text_.size());

    return;
  }

  const std::size_t focus = moved(selection_.focus, change);
  const std::size_t settled = boundary_from(focus);

  // A caret between two letters that are still there is on the line it was on.
  const bool stays =
      settled == focus && (selection_.focus < change.start || selection_.focus > change.before);

  selection_ = {
      .anchor = narrow(boundary_from(moved(selection_.anchor, change))),
      .focus = narrow(settled),
      .affinity = stays ? selection_.affinity : Affinity::kDownstream,
  };
}

Change EditState::set_value(std::string_view utf8, std::uint32_t app_seq) {
  const Mark before = mark();

  if (utf8 == text_) {
    if (planted::active(planted::kEchoResetsCaret)) selection_ = collapsed(text_.size());

    return since(before);
  }

  if (is_older(app_seq, seq_) && !planted::active(planted::kValueStaleApplied)) return {};
  std::string value = clean_text(utf8, limits_.multiline);

  // An echo, also when the text is over a limit that came later.
  if (value == text_) return {};
  fit(value, {.start = 0, .end = text_.size()});

  if (value == text_) return {};
  drop_composition();
  set_text(value);

  if (planted::active(planted::kAppWriteRaisesSeq)) ++seq_;

  return since(before);
}

Change EditState::set_focused(bool focused) {
  const Mark before = mark();

  if (!focused) {
    finish();
    history_.close();
  }

  focused_ = focused;

  return since(before);
}

Change EditState::set_limits(const Limits& limits) {
  const Mark before = mark();
  const Limits next = capped(limits);
  const bool joins_lines = limits_.multiline && !next.multiline;

  if (is_tighter(next, limits_)) history_.clear();
  limits_ = next;

  if (limits_.read_only || joins_lines) drop_composition();

  if (limits_.multiline || !text_.contains('\n')) return since(before);
  // A space takes the byte of its break, so the offsets stay; only a mark after it can join it.
  std::ranges::replace(text_, '\n', ' ');
  ++texts_;
  selection_.anchor = narrow(boundary_from(selection_.anchor));
  selection_.focus = narrow(boundary_from(selection_.focus));

  return since(before);
}

}  // namespace scx::edit
