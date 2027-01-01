#pragma once

#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <thread>
#include <vector>

#include "line_log.h"
#include "scx/services/service.h"
#include "steps.h"

namespace scx::services_model {

/**
 * Lets one of the two threads move at a time, so that a list of operations always gives the same
 * run. The service thread stops at the steps that the bridge names (steps.h) and goes on when the
 * frame thread says so. The frame thread stops nowhere: at its own steps it lets the service
 * thread take as many steps as the operation has planned for that place.
 */
class Baton {
 public:
  /** More steps than any run has. */
  static constexpr int kAll = 100'000;

  explicit Baton(LineLog& log) : log_(&log), frame_thread_(std::this_thread::get_id()) {}

  /** How far the service thread gets at each place that the next operation passes, in order. */
  void plan(std::vector<int> inside);
  /** Lets the service thread take so many steps, or fewer when it sleeps or has ended. */
  void advance(int count);

  /** Either thread is at this step. */
  void reach(services::Step step, services::CallKey key);

 private:
  enum class Service : std::uint8_t { kNotStarted, kMoving, kStopped, kAsleep, kEnded };

  void on_service_thread(services::Step step);
  void on_frame_thread(services::Step step);
  void stop_here();
  /** Waits until the service thread stands still: a sleeping one that was woken still moves. */
  void settle(std::unique_lock<std::mutex>& lock);
  bool still() const;

  LineLog* log_;
  std::thread::id frame_thread_;
  std::mutex mutex_;
  std::condition_variable changed_;
  Service service_ = Service::kNotStarted;
  /** The service thread was told of work since it last woke. */
  bool rung_ = false;
  std::vector<int> inside_;
};

}  // namespace scx::services_model
