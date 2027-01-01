#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "scx/core/geometry.h"

namespace scx::platform {

/** What to create. The size is the client area in logical points. */
struct WindowSpec {
  std::string title = "scx";
  float width = 800;
  float height = 500;
  /**
   * False creates the window hidden, so nothing shows until show(): an app that has no content yet
   * calls show() after its first frame is presented, and no blank client area is ever on screen.
   */
  bool visible = true;
};

/** The size of a window's client area, in both units, with the scale between them. */
struct WindowMetrics {
  float logical_width = 0;
  float logical_height = 0;
  /** Device pixels per logical point: 1.0 at 96 DPI on Windows, 2.0 on a Retina display. */
  float scale = 1;
  PixelSize pixels;
};

enum class EventKind : std::uint8_t {
  /** The user asked to close. The window stays open until the app calls request_close(). */
  kCloseRequested,
  /** The client area or the scale changed. Reconfigure the surface from metrics(). */
  kResized,
  /** The OS says the window's pixels may be stale (uncovered, restored). The loop draws a frame. */
  kExposed,
  /** The primary button went down at (x, y). */
  kPointerDown,
  /** The primary button went up at (x, y), inside the window or outside it. */
  kPointerUp,
  /** The press ended without an up (the window lost the mouse). */
  kPointerCancel,
};

struct Event {
  EventKind kind = EventKind::kResized;
  WindowMetrics metrics;
  /** For pointer events: the position in logical points, from the window's top left. */
  float x = 0;
  float y = 0;
};

/** Opaque stand-ins for the OS handle types, so no OS header reaches this one. */
struct NativeWindow;
struct NativeInstance;

/** What the GPU needs to create a surface. The pointers are owned by the window. */
struct NativeHandle {
  enum class Kind : std::uint8_t { kWin32, kCocoaView, kWebCanvas };

  Kind kind = Kind::kWin32;
  /** An HWND on Windows, an NSView on macOS. */
  NativeWindow* window = nullptr;
  /** An HINSTANCE on Windows, unused on macOS. A web canvas is named by the GPU layer
   * (#scx-canvas), so both are unused there. */
  NativeInstance* instance = nullptr;
};

class Window {
 public:
  Window() = default;
  Window(const Window&) = delete;
  Window& operator=(const Window&) = delete;
  Window(Window&&) = delete;
  Window& operator=(Window&&) = delete;
  virtual ~Window() = default;

  /**
   * Asks the run loop for one frame. Calls before that frame coalesce into one, so a burst of tree
   * changes costs one frame, and a call from inside on_event or on_frame asks for the next one.
   * From any thread, under the same condition as wake().
   */
  void invalidate() {
    invalidated_.store(true);
    wake();
  }

  /** True once per invalidation: reads the request and clears it. */
  bool take_invalidation() { return invalidated_.exchange(false); }

  virtual WindowMetrics metrics() const = 0;
  virtual NativeHandle native_handle() const = 0;
  /** Makes a window created with visible = false appear. Does nothing if it is already shown. */
  virtual void show() = 0;
  /** True from creation until request_close() has run. */
  virtual bool is_open() const = 0;
  /** Destroys the OS window. Safe to call twice. */
  virtual void request_close() = 0;
  /** Handles pending OS messages without blocking and returns the events they produced. */
  virtual std::vector<Event> poll_events() = 0;
  /**
   * Sleeps in the OS message wait until a message arrives, wake() is called or `timeout` passes
   * (no timeout: as long as it takes), handles what arrived and returns its events. The thread
   * uses no CPU while it waits.
   */
  virtual std::vector<Event> wait_events(std::optional<std::chrono::milliseconds> timeout) = 0;

  /**
   * Makes a wait_events() in progress, or the next one, return. Posts to the OS queue. Any thread
   * may call it, but another thread must have stopped calling before request_close() runs, which
   * clears the handle this reads.
   */
  virtual void wake() = 0;

 private:
  std::atomic<bool> invalidated_{false};
};

/** Implemented by the platform layer (scx-win, scx-mac). */
std::expected<std::unique_ptr<Window>, std::string> create_window(const WindowSpec& spec);

}  // namespace scx::platform
