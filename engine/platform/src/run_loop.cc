#include "scx/platform/run_loop.h"

#include <algorithm>
#include <vector>

namespace scx::platform {

namespace {

bool needs_frame(const Event& event) {
  return event.kind == EventKind::kResized || event.kind == EventKind::kExposed;
}

std::optional<std::chrono::milliseconds> wait_time(const FrameHandler& handler) {
  const auto due = handler.deadline();

  if (!due) return std::nullopt;
  const auto left = std::chrono::ceil<std::chrono::milliseconds>(*due - FrameHandler::Clock::now());

  return std::max(left, std::chrono::milliseconds::zero());
}

bool deadline_passed(const FrameHandler& handler) {
  const auto due = handler.deadline();

  return due && *due <= FrameHandler::Clock::now();
}

}  // namespace

void run(Window& window, FrameHandler& handler) {
  window.invalidate();

  while (window.is_open()) {
    bool frame = window.take_invalidation();

    // An invalidation already waiting must not sleep: only look at the OS queue.
    const std::vector<Event> events =
        frame ? window.poll_events() : window.wait_events(wait_time(handler));

    for (const Event& event : events) {
      handler.on_event(window, event);
      frame = frame || needs_frame(event);
    }

    if (window.is_open() && deadline_passed(handler)) handler.on_deadline(window);

    frame = window.take_invalidation() || frame;

    if (frame && window.is_open()) handler.on_frame(window);
  }
}

}  // namespace scx::platform
