#pragma once

#include <cstdint>

namespace scx::stress_daw {

/** One frame as the host saw it. Times are nanoseconds; start and end are steady_clock ticks. */
struct FrameRecord {
  std::uint64_t index = 0;
  std::int64_t start_ns = 0;
  /** After the draw call returned, which is after present when there is a window. */
  std::int64_t end_ns = 0;
  /** Everything before the draw: writing slots and calling JS. */
  std::int64_t tick_ns = 0;
  /** Inside the JS engine (calls, flush, microtask drain). */
  std::int64_t js_ns = 0;
  /** Applying batches in the frame. */
  std::int64_t apply_ns = 0;
  std::int64_t layout_ns = 0;
  std::int64_t paint_ns = 0;
  /** Atlas upload and Renderer::render as a whole; the next four are parts of it. */
  std::int64_t render_ns = 0;
  std::int64_t acquire_ns = 0;
  std::int64_t record_ns = 0;
  std::int64_t submit_ns = 0;
  std::int64_t present_ns = 0;
  /** Entries into the JS engine during the frame. */
  std::uint64_t js_entries = 0;
  /** The first meter slot and the playhead slot as the frame drew them. */
  float meter = 0;
  float playhead = 0;

  std::int64_t frame_ns() const { return end_ns - start_ns; }
  /** The frame without the two places it can wait for the display. */
  std::int64_t work_ns() const { return frame_ns() - acquire_ns - present_ns; }
};

}  // namespace scx::stress_daw
