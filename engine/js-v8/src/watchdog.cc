#include "watchdog.h"

namespace scx::js_v8 {

Watchdog::Watchdog(::v8::Isolate* isolate, std::chrono::milliseconds limit)
    : isolate_(isolate), limit_(limit), thread_([this] { watch(); }) {}

Watchdog::~Watchdog() {
  {
    const std::scoped_lock guard(lock_);

    stop_ = true;
  }

  wake_.notify_all();
  thread_.join();
}

void Watchdog::enter() {
  const std::scoped_lock guard(lock_);

  if (depth_++ != 0) return;
  started_ = std::chrono::steady_clock::now();
  fired_ = false;
  wake_.notify_all();
}

bool Watchdog::leave() {
  const std::scoped_lock guard(lock_);

  if (depth_ == 0) return false;
  --depth_;

  if (depth_ != 0) return false;
  const bool terminated = fired_;

  started_.reset();
  fired_ = false;

  // Cancelling is done here, on the isolate's own thread, so the next entry starts clean.
  if (terminated) isolate_->CancelTerminateExecution();

  return terminated;
}

void Watchdog::watch() {
  std::unique_lock lock(lock_);

  while (!stop_) {
    if (!started_ || fired_) {
      wake_.wait(lock);

      continue;
    }

    const auto deadline = *started_ + limit_;

    if (std::chrono::steady_clock::now() < deadline) {
      wake_.wait_until(lock, deadline);

      continue;
    }

    fired_ = true;
    isolate_->TerminateExecution();
  }
}

}  // namespace scx::js_v8
