#pragma once

#include <cstdint>
#include <span>
#include <string>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/tree/damage.h"

namespace scx::detail {

/** One forced frame of --bench. Times are nanoseconds. */
struct BenchFrame {
  /** From before the layout to after the render call, which is after present. */
  std::int64_t frame_ns = 0;
  std::int64_t layout_ns = 0;
  std::int64_t paint_ns = 0;
  std::int64_t damage_ns = 0;
  /** Atlas upload and Renderer::render as a whole; the next four are parts of it. */
  std::int64_t render_ns = 0;
  std::int64_t acquire_ns = 0;
  std::int64_t record_ns = 0;
  std::int64_t submit_ns = 0;
  std::int64_t present_ns = 0;
  std::uint32_t visited = 0;
  std::uint32_t culled = 0;
  std::uint32_t emitted = 0;
  std::uint32_t skipped = 0;
  std::uint32_t skipped_nodes = 0;
  std::uint32_t glyphs = 0;
  /** Draw runs before and after batching, whether the batcher ran (0 or 1), and its time. */
  std::uint32_t runs_before = 0;
  std::uint32_t runs_after = 0;
  std::uint32_t batched = 0;
  std::int64_t batch_ns = 0;
  /** Calls to operator new on the frame thread during the frame; zero without a counter. */
  std::uint64_t allocs = 0;

  /**
   * The frame's own work (D-46, the same as stress-daw): the frame without the two places it can
   * wait for the display, acquire and present, and so without vsync.
   */
  std::int64_t work_ns() const { return frame_ns - acquire_ns - present_ns; }
};

/** What perf.json says about the run besides the frames. */
struct BenchMeta {
  std::string app;
  std::string adapter;
  std::string backend;
  std::uint32_t nodes = 0;
  PixelSize pixels;
  float scale = 1;
  bool allocations_counted = false;
  /** The damage of the last frame, and how many of the measured frames it was not empty for. */
  tree::PixelRect last_damage;
};

/**
 * The frames of a --bench run: a warm-up that is thrown away and the measured frames. The storage
 * is reserved when it is made, so recording a frame allocates nothing (D-58 F).
 */
class Bench {
 public:
  Bench(std::uint32_t warmup, std::uint32_t measured);

  bool finished() const { return frames_.size() >= warmup_ + measured_; }
  void add(const BenchFrame& frame) { frames_.push_back(frame); }

  /** perf.json: percentiles of every stage over the measured frames (p50, p95, p99, max). */
  std::string json(const BenchMeta& meta) const;

 private:
  std::span<const BenchFrame> measured() const;

  std::uint32_t warmup_;
  std::uint32_t measured_;
  std::vector<BenchFrame> frames_;
};

}  // namespace scx::detail
