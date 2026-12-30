#pragma once

#include <functional>
#include <vector>

#include "scx/platform/window.h"

namespace scx::platform {

/** A window's client size in logical points and its backing scale, as the OS reports them. */
struct WindowGeometry {
  double width = 0;
  double height = 0;
  double scale = 1;
};

/**
 * Turns what the OS reports into WindowMetrics. A scale that is not finite and positive becomes 1,
 * a size that is not finite becomes 0, and device pixels are the rounded product, so the surface
 * size and the layer size always come from one computation.
 */
WindowMetrics make_metrics(const WindowGeometry& geometry);

/** The events a window has produced since the last poll. Cocoa callbacks write, poll_events reads.
 */
class EventQueue {
 public:
  /** Sets the baseline without queuing an event, for the geometry at creation. */
  void reset(const WindowGeometry& geometry);
  /** Queues kResized when the device size or the scale differs from the last one seen. */
  void note_geometry(const WindowGeometry& geometry);
  void push_close_request();
  /** Queues kExposed: the window came back from minimized or occluded, so its pixels are stale. */
  void push_exposed();
  /** Queues a pointer event at a position in logical points from the top left. */
  void push_pointer(EventKind kind, double x, double y);
  std::vector<Event> take();
  bool empty() const { return pending_.empty(); }
  /** Called after each event is queued, whichever callback queued it. */
  void set_listener(std::function<void()> listener);

 private:
  void push(const Event& event);

  WindowMetrics last_;
  std::vector<Event> pending_;
  std::function<void()> listener_;
};

}  // namespace scx::platform
