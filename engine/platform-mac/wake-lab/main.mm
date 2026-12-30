#import <AppKit/AppKit.h>
#include <dispatch/dispatch.h>

#include <chrono>
#include <cstddef>
#include <exception>
#include <iostream>
#include <optional>
#include <string_view>
#include <vector>

#include "scx/platform/run_loop.h"
#include "scx/platform/window.h"

// Runs a hidden window on the real run loop and fires each AppKit callback that queues an event,
// without any NSEvent: from a main-queue block while the loop sleeps, and between two waits. It
// prints one JSON line per step; tools/e2e/wake.test.ts judges them.

namespace {

using scx::platform::Event;
using scx::platform::EventKind;
using scx::platform::Window;
using Clock = scx::platform::FrameHandler::Clock;

constexpr auto kSettle = std::chrono::milliseconds(1000);
constexpr auto kAfterEvent = std::chrono::milliseconds(200);
// A step whose event is not delivered by then has slept on it.
constexpr auto kGiveUp = std::chrono::milliseconds(2000);
constexpr auto kQuiet = std::chrono::milliseconds(1000);
constexpr int64_t kFireAfterMs = 100;

struct Step {
  const char* name;
  EventKind expected;
  bool inside_wait;
};

constexpr const char* kResize = "resize";
constexpr const char* kRestore = "restore";
constexpr const char* kResignKey = "resign-key";

const Step kSteps[] = {
    {.name = kRestore, .expected = EventKind::kExposed, .inside_wait = true},
    {.name = kResignKey, .expected = EventKind::kPointerCancel, .inside_wait = true},
    {.name = kResize, .expected = EventKind::kResized, .inside_wait = true},
    {.name = kRestore, .expected = EventKind::kExposed, .inside_wait = false},
    {.name = kResignKey, .expected = EventKind::kPointerCancel, .inside_wait = false},
    {.name = kResize, .expected = EventKind::kResized, .inside_wait = false},
};

void call_back(NSWindow* window, std::string_view name) {
  NSNotificationCenter* const center = [NSNotificationCenter defaultCenter];

  if (name == kRestore) {
    [center postNotificationName:NSWindowDidDeminiaturizeNotification object:window];
  } else if (name == kResignKey) {
    [center postNotificationName:NSWindowDidResignKeyNotification object:window];
  } else {
    const NSSize size = window.contentView.frame.size;

    [window setContentSize:NSMakeSize(size.width > 300 ? 280 : 320, size.height)];
  }
}

class Lab final : public scx::platform::FrameHandler {
 public:
  explicit Lab(NSWindow* window) : window_(window), deadline_(Clock::now() + kSettle) {}

  void on_event(Window& /*window*/, const Event& event) override {
    if (quiet_) ++events_;

    if (!running_ || delivered_ || event.kind != kSteps[step_].expected) return;
    delivered_ = true;
    by_timeout_ = last_wake_timed_out_;
    deadline_ = Clock::now() + kAfterEvent;
  }

  void on_frame(Window& /*window*/) override { ++frames_; }

  void on_wake(bool timed_out) override {
    last_wake_timed_out_ = timed_out;

    if (quiet_) ++wakes_;
  }

  std::optional<Clock::time_point> deadline() const override { return deadline_; }

  void on_deadline(Window& window) override {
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

    if (step_ == std::size(kSteps)) {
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
  void start() {
    const Step& step = kSteps[step_];

    running_ = true;
    delivered_ = false;
    by_timeout_ = false;
    frames_ = 0;
    deadline_ = Clock::now() + kGiveUp;

    if (!step.inside_wait) {
      call_back(window_, step.name);

      return;
    }

    NSWindow* const window = window_;
    const char* const name = step.name;

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kFireAfterMs * NSEC_PER_MSEC),
                   dispatch_get_main_queue(), ^{
                     call_back(window, name);
                   });
  }

  void report() const {
    const Step& step = kSteps[step_];

    std::cout << R"({"type":"step","name":")" << step.name << R"(","when":")"
              << (step.inside_wait ? "in-wait" : "before-wait") << R"(","delivered":)"
              << (delivered_ ? "true" : "false") << R"(,"byTimeout":)"
              << (by_timeout_ ? "true" : "false") << R"(,"frames":)" << frames_ << "}\n"
              << std::flush;
  }

  NSWindow* window_;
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

}  // namespace

int main() {
  try {
    const auto window = scx::platform::create_window(
        {.title = "scx-wake-lab", .width = 320, .height = 200, .visible = false});

    if (!window) {
      std::cerr << "scx-wake-lab: " << window.error() << '\n';

      return 1;
    }

    // SAFETY: on macOS the handle is the window's NSView, which the window keeps alive.
    NSView* const view = (__bridge NSView*)(*window)->native_handle().window;
    Lab lab(view.window);

    scx::platform::run(**window, lab);

    return 0;
  } catch (const std::exception& error) {
    std::cerr << "scx-wake-lab: " << error.what() << '\n';

    return 1;
  }
}
