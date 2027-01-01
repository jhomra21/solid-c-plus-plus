#pragma once

#include <chrono>
#include <optional>

#include "scx/platform/window.h"

namespace scx::platform {

/** The app side of the loop. Everything runs on the thread that calls run(). */
class FrameHandler {
 public:
  using Clock = std::chrono::steady_clock;

  FrameHandler() = default;
  FrameHandler(const FrameHandler&) = delete;
  FrameHandler& operator=(const FrameHandler&) = delete;
  FrameHandler(FrameHandler&&) = delete;
  FrameHandler& operator=(FrameHandler&&) = delete;
  virtual ~FrameHandler() = default;

  virtual void on_event(Window& window, const Event& event) = 0;

  /**
   * Whether on_turn() has work already, whatever the OS says: the loop asks before it sleeps, so
   * work that arrived since the last turn is never slept on, even if its wake() was lost.
   */
  virtual bool turn_due() const { return false; }
  /**
   * Once in each turn, after the turn's events and deadline and before its frame, also when no
   * frame is drawn and when the window is hidden. A change it makes to the tree is drawn by the
   * frame of the same turn. Do nothing here when nothing is due.
   */
  virtual void on_turn(Window& /*window*/) {}

  /**
   * Called when the window needs pixels: the first turn, a resize or scale change, an expose, and
   * after Window::invalidate(). Paint and present here. An app that animates calls
   * Window::invalidate() from here to ask for the next frame; one that is still draws nothing.
   */
  virtual void on_frame(Window& window) = 0;

  /**
   * The loop took a Window::invalidate(), so the next on_frame has one behind it, whatever OS
   * events share that frame.
   */
  virtual void on_invalidated() {}

  /**
   * The loop's OS wait returned. timed_out says that it ran to its limit: only the handler's own
   * deadline() sets one, so these are the wakes the app asked for. The others are OS messages,
   * whose number depends on what else the machine does.
   */
  virtual void on_wake(bool timed_out) { static_cast<void>(timed_out); }

  /** When the loop must wake with no OS message, for a timer. None means it can sleep forever. */
  virtual std::optional<Clock::time_point> deadline() const { return std::nullopt; }
  /**
   * Called once the deadline has passed. It, or the on_turn() after it, must move or clear the
   * deadline, or the loop spins.
   */
  virtual void on_deadline(Window& /*window*/) {}
};

/**
 * Runs until the window is closed. The loop draws on demand: it sleeps in the OS message wait and
 * calls on_frame only for a resize, an expose or an invalidate(). A turn is the OS events, the
 * deadline, on_turn, then the frame if one is wanted. A close request is forwarded to
 * the handler, which decides whether to call Window::request_close(). Presenting (vsync) still
 * paces a run of frames, so a handler that invalidates every frame runs at the display's rate.
 *
 * How on-demand drawing can fail, and what stops it:
 * - A missed invalidation leaves a stale frame (after a resize, a DPI change, a restore from
 *   minimize, a tree change). The platform queues kResized for every size or scale change and
 *   kExposed for WM_PAINT and its Cocoa equivalents; the tree's owner invalidates after each
 *   applied batch (Document's change listener).
 * - A busy loop from an invalidation storm. invalidate() sets one flag, so a storm is one frame
 *   per turn, and the present call (Fifo) holds a turn to the display rate. Only the handler's
 *   own repeated invalidate() can keep the loop running; nothing in the platform layer does.
 * - WM_PAINT not validated, so Windows sends it forever. The Win32 window calls BeginPaint and
 *   EndPaint for it.
 * - A wake that nobody consumes: wake() only breaks the wait, and the turn after it draws only if
 *   the flag is set, so a stray wake costs one empty turn, not a frame.
 * - A frame-limited run (--frames N in the examples) that stops early or hangs. The handler
 *   invalidates after each frame until N are drawn, then closes the window.
 * - A minimized window. Win32 sends no kResized for SIZE_MINIMIZED, and the loop sleeps; the
 *   restore sends WM_SIZE, which draws. A frame asked for while minimized sees a zero-size
 *   viewport and the renderer skips it.
 */
void run(Window& window, FrameHandler& handler);

}  // namespace scx::platform
