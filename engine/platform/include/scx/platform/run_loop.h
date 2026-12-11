#pragma once

#include "scx/platform/window.h"

namespace scx::platform {

/** The app side of the loop. Everything runs on the thread that calls run(). */
class FrameHandler {
 public:
  FrameHandler() = default;
  FrameHandler(const FrameHandler&) = delete;
  FrameHandler& operator=(const FrameHandler&) = delete;
  FrameHandler(FrameHandler&&) = delete;
  FrameHandler& operator=(FrameHandler&&) = delete;
  virtual ~FrameHandler() = default;

  virtual void on_event(Window& window, const Event& event) = 0;
  /** Called once per loop turn after events. Paint and present here. */
  virtual void on_frame(Window& window) = 0;
};

/**
 * Runs until the window is closed: events, then one frame, repeated. Painting is throttled by the
 * present call (vsync), not by the loop. A close request is forwarded to the handler, which decides
 * whether to call Window::request_close().
 */
void run(Window& window, FrameHandler& handler);

}  // namespace scx::platform
