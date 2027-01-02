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
  /** Paint: nodes walked, nodes whose own drawing was skipped, nodes that drew, and instances. */
  std::uint32_t visited = 0;
  std::uint32_t culled = 0;
  std::uint32_t emitted = 0;
  /** Subtrees skipped whole, and the nodes in them (visited + skipped_nodes is every node reached).
   */
  std::uint32_t skipped = 0;
  std::uint32_t skipped_nodes = 0;
  std::uint32_t glyphs = 0;
  /** Draw runs before and after batching, whether the batcher ran (0 or 1), and its time. */
  std::uint32_t runs_before = 0;
  std::uint32_t runs_after = 0;
  std::uint32_t batched = 0;
  std::int64_t batch_ns = 0;
  /** The text cache during the frame: lookups that hit and missed, evictions, atlas resets. */
  std::uint64_t text_hits = 0;
  std::uint64_t text_misses = 0;
  std::uint64_t text_evictions = 0;
  std::uint64_t atlas_resets = 0;
  /** The cache's size at the end of the frame. */
  std::uint64_t text_bytes = 0;
  std::uint64_t text_entries = 0;
  /** Yoga passes, and texts Yoga asked the size of. */
  std::uint64_t layout_passes = 0;
  std::uint64_t layout_measures = 0;
  /** Calls to operator new on the frame thread during the frame (alloc_counter.h). */
  std::uint64_t allocs = 0;
  /** Entries into the JS engine during the frame. */
  std::uint64_t js_entries = 0;
  /** The first meter slot and the playhead slot as the frame drew them. */
  float meter = 0;
  float playhead = 0;

  std::int64_t frame_ns() const { return end_ns - start_ns; }
  /**
   * The frame's own work (D-46): everything from before the tick to after the draw call (JS, apply,
   * layout, paint, record, submit) without the two places it can wait for the display, acquire and
   * present, and so without vsync. The frame-time limits are checked against this.
   */
  std::int64_t work_ns() const { return frame_ns() - acquire_ns - present_ns; }
};

}  // namespace scx::stress_daw
