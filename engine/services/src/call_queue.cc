#include "call_queue.h"

#include <algorithm>
#include <utility>

namespace scx::services {

bool CallQueue::push(Job job) {
  {
    const std::scoped_lock lock(mutex_);

    if (overdue_) return false;
    waiting_.push_back(std::move(job));
  }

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

  std::erase_if(waiting_, [key](const Job& job) { return job.key == key; });

  if (running_ && running_->key == key) cancel_running();
}

void CallQueue::cancel_session(SessionId session) {
  const std::scoped_lock lock(mutex_);

  std::erase_if(waiting_, [session](const Job& job) { return job.key.session == session; });

  if (running_ && running_->key.session == session) cancel_running();
}

void CallQueue::time_out(CallKey key) {
  const std::scoped_lock lock(mutex_);

  std::erase_if(waiting_, [key](const Job& job) { return job.key == key; });

  if (!running_) return;
  overdue_ = true;

  if (running_->key == key) cancel_running();
}

bool CallQueue::finish(std::chrono::steady_clock::time_point limit) {
  {
    const std::scoped_lock lock(mutex_);

    finishing_ = true;
  }

  arrived_.set();
  std::unique_lock lock(mutex_);

  if (changed_.wait_until(lock, limit, [this] { return ended_; })) return true;
  waiting_.clear();
  cancel_running();

  return false;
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

void CallQueue::ended() {
  const std::scoped_lock lock(mutex_);

  ended_ = true;
  changed_.notify_all();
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
