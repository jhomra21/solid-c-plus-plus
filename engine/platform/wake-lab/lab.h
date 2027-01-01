#pragma once

#include <array>
#include <chrono>
#include <cstddef>
#include <functional>
#include <iostream>
#include <optional>
#include <string_view>
#include <utility>

#include "scx/core/nth.h"
#include "scx/platform/run_loop.h"
#include "scx/platform/window.h"

/**
 * What scx-wake-lab does on both platforms: runs a hidden window on the real run loop and makes
 * the OS call back into the window, with no OS event of its own, from inside a wait and between two
 * waits. It prints one JSON line per step; tools/e2e/wake.test.ts judges them.
 */
namespace scx::wake_lab {

inline constexpr std::string_view kResize = "resize";
inline constexpr std::string_view kRestore = "restore";
inline constexpr std::string_view kResignKey = "resign-key";

/** What the platform's main gives the lab. */
struct Platform {
  /** Makes the OS call the window back for the named step, now. */
  std::function<void(std::string_view name)> call_back;
  /** Runs call_back(name) from inside the loop's OS wait, some time from now. */
  std::function<void(std::string_view name)> call_back_in_wait;
};

struct Step {
  std::string_view name;
  platform::EventKind expected;
  bool inside_wait;
};

class Lab final : public platform::FrameHandler {
 public:
  explicit Lab(Platform platform)
      : platform_(std::move(platform)), deadline_(Clock::now() + kSettle) {}

  void on_event(platform::Window& /*window*/, const platform::Event& event) override {
    if (quiet_) ++events_;

    if (!running_ || delivered_ || event.kind != nth(kSteps, step_).expected) return;
    delivered_ = true;
    by_timeout_ = last_wake_timed_out_;
    deadline_ = Clock::now() + kAfterEvent;
  }

  void on_frame(platform::Window& /*window*/) override { ++frames_; }

  void on_wake(bool timed_out) override {
    last_wake_timed_out_ = timed_out;

    if (quiet_) ++wakes_;
  }

  std::optional<Clock::time_point> deadline() const override { return deadline_; }

  void on_deadline(platform::Window& window) override {
    if (quiet_) {
      std::cout << R"({"type":"quiet","frames":)" << frames_ << R"(,"events":)" << events_
                << R"(,"wakes":)" << wakes_ << "}\n"
                << std::flush;
      window.request_close();

      return;
    }

    if (running_) {
      report();
      ++step_;
    }

    if (step_ == kSteps.size()) {
      quiet_ = true;
      frames_ = 0;
      // The wait that ends the quiet stretch is counted too.
      wakes_ = 0;
      deadline_ = Clock::now() + kQuiet;

      return;
    }

    start();
  }

 private:
  static constexpr auto kSettle = std::chrono::milliseconds(1000);
  static constexpr auto kAfterEvent = std::chrono::milliseconds(200);
  /** A step whose event is not delivered by then has slept on it. */
  static constexpr auto kGiveUp = std::chrono::milliseconds(2000);
  static constexpr auto kQuiet = std::chrono::milliseconds(1000);

  static constexpr auto kSteps = std::to_array<Step>({
      {.name = kRestore, .expected = platform::EventKind::kExposed, .inside_wait = true},
      {.name = kResignKey, .expected = platform::EventKind::kPointerCancel, .inside_wait = true},
      {.name = kResize, .expected = platform::EventKind::kResized, .inside_wait = true},
      {.name = kRestore, .expected = platform::EventKind::kExposed, .inside_wait = false},
      {.name = kResignKey, .expected = platform::EventKind::kPointerCancel, .inside_wait = false},
      {.name = kResize, .expected = platform::EventKind::kResized, .inside_wait = false},
  });

  void start() {
    const Step& step = nth(kSteps, step_);

    running_ = true;
    delivered_ = false;
    by_timeout_ = false;
    frames_ = 0;
    deadline_ = Clock::now() + kGiveUp;

    if (step.inside_wait) {
      platform_.call_back_in_wait(step.name);
    } else {
      platform_.call_back(step.name);
    }
  }

  void report() const {
    const Step& step = nth(kSteps, step_);

    std::cout << R"({"type":"step","name":")" << step.name << R"(","when":")"
              << (step.inside_wait ? "in-wait" : "before-wait") << R"(","delivered":)"
              << (delivered_ ? "true" : "false") << R"(,"byTimeout":)"
              << (by_timeout_ ? "true" : "false") << R"(,"frames":)" << frames_ << "}\n"
              << std::flush;
  }

  Platform platform_;
  std::optional<Clock::time_point> deadline_;
  std::size_t step_ = 0;
  int frames_ = 0;
  int events_ = 0;
  int wakes_ = 0;
  bool running_ = false;
  bool delivered_ = false;
  bool by_timeout_ = false;
  bool last_wake_timed_out_ = false;
  bool quiet_ = false;
};

/** Opens the hidden window and runs the lab on it. */
inline int run(const std::function<Platform(const platform::Window&)>& connect) {
  const auto window = platform::create_window(
      {.title = "scx-wake-lab", .width = 320, .height = 200, .visible = false});

  if (!window) {
    std::cerr << "scx-wake-lab: " << window.error() << '\n';

    return 1;
  }

  Lab lab(connect(**window));

  platform::run(**window, lab);

  return 0;
}

}  // namespace scx::wake_lab
