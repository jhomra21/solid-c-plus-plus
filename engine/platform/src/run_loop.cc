#include "scx/platform/run_loop.h"

namespace scx::platform {

void run(Window& window, FrameHandler& handler) {
  while (window.is_open()) {
    for (const Event& event : window.poll_events()) handler.on_event(window, event);

    if (window.is_open()) handler.on_frame(window);
  }
}

}  // namespace scx::platform
