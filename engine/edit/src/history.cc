#include "scx/edit/history.h"

#include <iterator>

#include "scx/core/nth.h"
#include "scx/core/planted.h"

namespace scx::edit {

namespace {

std::size_t bytes_of(const Step& step) { return step.removed.size() + step.inserted.size(); }

/** Typed right after the text of the step. */
bool goes_on(const Step& step, const Edit& edit) {
  const bool pasted =
      planted::active(planted::kUndoMergesAcrossPaste) && step.kind == EditKind::kAlone;

  return (step.kind == EditKind::kTyping || pasted) && edit.removed.empty() &&
         edit.at == step.at + step.inserted.size();
}

/** Every other kind grows what was removed, on one side or on both. */
bool grows(const Step& step, const Edit& edit) {
  return step.kind == edit.kind && step.inserted.empty() && edit.at <= step.at &&
         step.at <= edit.at + edit.removed.size();
}

}  // namespace

bool History::is_typing() const {
  return open_ && done_ > 0 && nth(steps_, done_ - 1).kind == EditKind::kTyping;
}

bool History::joins(const Edit& edit) const {
  if (!open_ || done_ == 0) return false;
  const Step& step = nth(steps_, done_ - 1);

  return edit.kind == EditKind::kTyping ? goes_on(step, edit) : grows(step, edit);
}

void History::join(const Edit& edit, const Range& after) {
  Step& step = nth(steps_, done_ - 1);

  bytes_ += edit.removed.size() + edit.inserted.size();

  if (edit.kind != EditKind::kTyping) {
    const std::size_t left = step.at - edit.at;

    step.removed.insert(0, edit.removed.substr(0, left));
    step.removed.append(edit.removed.substr(left));
    step.at = edit.at;
  }

  step.inserted.append(edit.inserted);
  step.after = after;
}

void History::record(const Edit& edit, const Range& before, const Range& after) {
  drop_undone();

  if (joins(edit)) {
    join(edit, after);
  } else {
    steps_.push_back({
        .at = edit.at,
        .removed = std::string(edit.removed),
        .inserted = std::string(edit.inserted),
        .before = before,
        .after = after,
        .kind = edit.kind,
    });
    bytes_ += bytes_of(steps_.back());
    done_ = steps_.size();
  }

  open_ = edit.kind != EditKind::kAlone || planted::active(planted::kUndoMergesAcrossPaste);
  drop_old();
}

void History::drop_undone() {
  while (steps_.size() > done_) {
    bytes_ -= bytes_of(steps_.back());
    steps_.pop_back();
  }
}

void History::drop_old() {
  std::size_t dropped = 0;

  while (steps_.size() - dropped > 1 &&
         (steps_.size() - dropped > kMaxSteps || bytes_ > kMaxBytes)) {
    bytes_ -= bytes_of(nth(steps_, dropped));
    ++dropped;
  }

  steps_.erase(steps_.begin(), std::next(steps_.begin(), static_cast<std::ptrdiff_t>(dropped)));
  done_ -= dropped;
}

void History::clear() {
  steps_.clear();
  done_ = 0;
  bytes_ = 0;
  open_ = false;
}

const Step* History::undo() {
  open_ = false;

  if (done_ == 0) return nullptr;
  --done_;

  return &nth(steps_, done_);
}

const Step* History::redo() {
  open_ = false;

  if (done_ == steps_.size()) return nullptr;
  ++done_;

  return &nth(steps_, done_ - 1);
}

}  // namespace scx::edit
