#include "call_queue.h"

#include <algorithm>
#include <utility>

#include "scx/core/planted.h"
#include "steps.h"

namespace scx::services {

bool CallQueue::push(Job job) {
  {
    const std::scoped_lock lock(mutex_);

    if (overdue_) return false;
    waiting_.push_back(std::move(job));
  }

  reach(Step::kRings, CallKey());
  arrived_.set();

  return true;
}

void CallQueue::cancel_running() {
  if (!running_) return;
  running_->cancelled = true;
  changed_.notify_all();
}

void CallQueue::cancel(CallKey key) {
  const std::scoped_lock lock(mutex_);

  if (!planted::active(planted::kServiceCancelledRuns)) {
    std::erase_if(waiting_, [key](const Job& job) { return job.key == key; });
  }

  if (running_ && running_->key == key) cancel_running();
}

void CallQueue::cancel_session(SessionId session) {
  const std::scoped_lock lock(mutex_);

  std::erase_if(waiting_, [session](const Job& job) { return job.key.session == session; });

  if (running_ && running_->key.session == session) cancel_running();
}

void CallQueue::time_out(CallKey key) {
  const std::scoped_lock lock(mutex_);

  const bool waited =
      std::erase_if(waiting_, [key](const Job& job) { return job.key == key; }) != 0;

  if (!running_) return;
  const bool runs = running_->key == key;

  if (waited || runs || planted::active(planted::kServiceTimeoutMarksNext)) overdue_ = true;

  if (runs) cancel_running();
}

void CallQueue::finish() {
  {
    const std::scoped_lock lock(mutex_);

    finishing_ = true;

    if (planted::active(planted::kServiceDropsAtClose)) waiting_.clear();
  }

  reach(Step::kRings, CallKey());
  arrived_.set();
}

void CallQueue::abandon() {
  const std::scoped_lock lock(mutex_);

  waiting_.clear();
  cancel_running();
}

std::optional<Job> CallQueue::next() {
  const std::scoped_lock lock(mutex_);

  if (waiting_.empty()) return std::nullopt;
  Job job = std::move(waiting_.front());

  waiting_.pop_front();
  running_ = Running{.key = job.key};

  return job;
}

bool CallQueue::done() const {
  const std::scoped_lock lock(mutex_);

  return finishing_ && waiting_.empty();
}

void CallQueue::ran() {
  const std::scoped_lock lock(mutex_);

  running_.reset();
  overdue_ = false;
}

bool CallQueue::cancelled_locked(CallKey key) const {
  // A token that outlived its call has nobody waiting for it either.
  return !running_ || running_->key != key || running_->cancelled;
}

bool CallQueue::cancelled(CallKey key) const {
  const std::scoped_lock lock(mutex_);

  return cancelled_locked(key);
}

bool CallQueue::wait_cancelled(CallKey key, std::chrono::milliseconds limit) {
  std::unique_lock lock(mutex_);

  return changed_.wait_for(lock, limit, [this, key] { return cancelled_locked(key); });
}

}  // namespace scx::services
