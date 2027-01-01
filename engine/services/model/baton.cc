#include "baton.h"

#include <chrono>
#include <cstdlib>
#include <format>
#include <iostream>
#include <string_view>
#include <utility>

namespace scx::services_model {

namespace {

using services::Step;

/** The names that tools/tear/gen/service-checks.ts reads. */
std::string_view name_of(Step step) {
  switch (step) {
    case Step::kStarted:
      return "started";
    case Step::kIdle:
      return "idle";
    case Step::kWoke:
      return "woke";
    case Step::kTook:
      return "took";
    case Step::kReturned:
      return "returned";
    case Step::kFree:
      return "free";
    case Step::kAnswered:
      return "answered";
    case Step::kDone:
      return "done";
    case Step::kRings:
      return "rings";
    case Step::kQueued:
      return "queued";
    case Step::kTimedOut:
      return "timed-out";
    case Step::kMarked:
      return "marked";
    case Step::kForgotten:
      return "forgotten";
    case Step::kFinishing:
      return "finishing";
    case Step::kClosing:
      return "closing";
  }

  return "unknown";
}

}  // namespace

void Baton::plan(std::vector<int> inside) { inside_ = std::move(inside); }

bool Baton::still() const {
  if (service_ == Service::kMoving) return false;

  return !rung_ || service_ == Service::kStopped || service_ == Service::kEnded;
}

void Baton::settle(std::unique_lock<std::mutex>& lock) {
  constexpr std::chrono::seconds kLimit{20};

  if (changed_.wait_for(lock, kLimit, [this] { return still(); })) return;
  // The run cannot go on, and its service thread would never end.
  std::cout << R"({"type":"stuck","message":"the service thread was told to move and did not"})"
            << '\n'
            << std::flush;
  std::_Exit(1);
}

void Baton::advance(int count) {
  std::unique_lock lock(mutex_);

  settle(lock);

  for (int step = 0; step < count && service_ == Service::kStopped; ++step) {
    service_ = Service::kMoving;
    changed_.notify_all();
    settle(lock);
  }
}

void Baton::stop_here() {
  std::unique_lock lock(mutex_);

  service_ = Service::kStopped;
  changed_.notify_all();
  changed_.wait(lock, [this] { return service_ == Service::kMoving; });
}

void Baton::on_service_thread(Step step) {
  switch (step) {
    case Step::kIdle:
    case Step::kDone: {
      const std::scoped_lock lock(mutex_);

      service_ = step == Step::kIdle ? Service::kAsleep : Service::kEnded;
      changed_.notify_all();

      return;
    }

    case Step::kWoke: {
      std::unique_lock lock(mutex_);

      // The wait of the OS may return for nothing, and that must not move this thread.
      changed_.wait(lock, [this] { return rung_; });
      rung_ = false;
      break;
    }

    default:
      break;
  }

  stop_here();
}

void Baton::on_frame_thread(Step step) {
  if (step == Step::kMarked) return;

  if (step == Step::kRings) {
    const std::scoped_lock lock(mutex_);

    rung_ = true;
    changed_.notify_all();

    return;
  }

  int steps = 0;

  if (!inside_.empty()) {
    steps = inside_.front();
    inside_.erase(inside_.begin());
  }

  advance(steps);
}

void Baton::reach(Step step, services::CallKey key) {
  // At these two the frame thread may be moving, and the log is its.
  if (step != Step::kStarted && step != Step::kWoke) {
    log_->add(std::format(R"({{"type":"step","at":"{}","session":{},"id":{}}})", name_of(step),
                          key.session, key.id));
  }

  if (std::this_thread::get_id() == frame_thread_) {
    on_frame_thread(step);
  } else {
    on_service_thread(step);
  }
}

}  // namespace scx::services_model
