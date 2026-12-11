#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <string>
#include <vector>

#include "scx/core/geometry.h"

namespace scx::platform {

/** What to create. The size is the client area in logical points. */
struct WindowSpec {
  std::string title = "scx";
  float width = 800;
  float height = 500;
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
};

struct Event {
  EventKind kind = EventKind::kResized;
  WindowMetrics metrics;
};

/** Opaque stand-ins for the OS handle types, so no OS header reaches this one. */
struct NativeWindow;
struct NativeInstance;

/** What the GPU needs to create a surface. The pointers are owned by the window. */
struct NativeHandle {
  enum class Kind : std::uint8_t { kWin32, kCocoaView };

  Kind kind = Kind::kWin32;
  /** An HWND on Windows, an NSView on macOS. */
  NativeWindow* window = nullptr;
  /** An HINSTANCE on Windows, unused on macOS. */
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

  virtual WindowMetrics metrics() const = 0;
  virtual NativeHandle native_handle() const = 0;
  /** True from creation until request_close() has run. */
  virtual bool is_open() const = 0;
  /** Destroys the OS window. Safe to call twice. */
  virtual void request_close() = 0;
  /** Handles pending OS messages without blocking and returns the events they produced. */
  virtual std::vector<Event> poll_events() = 0;
};

/** Implemented by the platform layer (scx-win, scx-mac). */
std::expected<std::unique_ptr<Window>, std::string> create_window(const WindowSpec& spec);

}  // namespace scx::platform
