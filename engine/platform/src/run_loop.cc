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

bool take_invalidation(Window& window, FrameHandler& handler) {
  if (!window.take_invalidation()) return false;
  handler.on_invalidated();

  return true;
}

// On the Mac the first nextEventMatchingMask call takes 30 to 40 ms (AppKit starting event
// delivery) and holds nothing a first frame needs; the window is still hidden, so waiting for it
// only delays the first visible pixels. Events that arrived meanwhile are handled on the next turn.
void draw_before_first_poll(Window& window, FrameHandler& handler) {
  handler.on_turn(window);

  if (take_invalidation(window, handler) && window.is_open()) handler.on_frame(window);
}

// Work already waiting, a frame or a turn, must not sleep: only look at the OS queue.
std::vector<Event> next_events(Window& window, FrameHandler& handler, bool frame) {
  if (frame || handler.turn_due()) return window.poll_events();
  const auto limit = wait_time(handler);
  const auto before = FrameHandler::Clock::now();
  std::vector<Event> events = window.wait_events(limit);
  handler.on_wake(limit && FrameHandler::Clock::now() - before >= *limit);

  return events;
}

}  // namespace

void run(Window& window, FrameHandler& handler) {
  window.invalidate();

  draw_before_first_poll(window, handler);

  while (window.is_open()) {
    bool frame = take_invalidation(window, handler);

    const std::vector<Event> events = next_events(window, handler, frame);

    for (const Event& event : events) {
      handler.on_event(window, event);
      frame = frame || needs_frame(event);
    }

    if (window.is_open() && deadline_passed(handler)) handler.on_deadline(window);

    if (window.is_open()) handler.on_turn(window);

    frame = take_invalidation(window, handler) || frame;

    if (frame && window.is_open()) handler.on_frame(window);
  }
}

}  // namespace scx::platform
