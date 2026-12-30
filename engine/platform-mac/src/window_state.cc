#include "window_state.h"

#include <cmath>
#include <utility>

namespace scx::platform {

namespace {

double finite_or(double value, double fallback) { return std::isfinite(value) ? value : fallback; }

std::uint32_t device_pixels(double logical, double scale) {
  return static_cast<std::uint32_t>(std::lround(std::fmax(logical, 0.0) * scale));
}

}  // namespace

WindowMetrics make_metrics(const WindowGeometry& geometry) {
  const double scale = geometry.scale > 0 ? finite_or(geometry.scale, 1.0) : 1.0;
  const double width = std::fmax(finite_or(geometry.width, 0.0), 0.0);
  const double height = std::fmax(finite_or(geometry.height, 0.0), 0.0);

  return {
      .logical_width = static_cast<float>(width),
      .logical_height = static_cast<float>(height),
      .scale = static_cast<float>(scale),
      .pixels = {.width = device_pixels(width, scale), .height = device_pixels(height, scale)},
  };
}

void EventQueue::reset(const WindowGeometry& geometry) { last_ = make_metrics(geometry); }

void EventQueue::note_geometry(const WindowGeometry& geometry) {
  const WindowMetrics metrics = make_metrics(geometry);

  if (metrics.pixels == last_.pixels && metrics.scale == last_.scale) return;
  last_ = metrics;
  push({.kind = EventKind::kResized, .metrics = metrics});
}

void EventQueue::push_close_request() {
  push({.kind = EventKind::kCloseRequested, .metrics = last_});
}

void EventQueue::push_exposed() { push({.kind = EventKind::kExposed, .metrics = last_}); }

void EventQueue::push_pointer(EventKind kind, double x, double y) {
  push({
      .kind = kind,
      .metrics = last_,
      .x = static_cast<float>(finite_or(x, 0.0)),
      .y = static_cast<float>(finite_or(y, 0.0)),
  });
}

void EventQueue::set_listener(std::function<void()> listener) { listener_ = std::move(listener); }

void EventQueue::push(const Event& event) {
  pending_.push_back(event);

  if (listener_) listener_();
}

std::vector<Event> EventQueue::take() { return std::exchange(pending_, {}); }

}  // namespace scx::platform
