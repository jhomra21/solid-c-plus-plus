#pragma once

#include <cstdint>
#include <expected>
#include <string>
#include <vector>

#include "options.h"
#include "record.h"
#include "stress.h"

namespace scx::stress_daw {

/** Frames drawn after the stalled one, to show the scene moving again. */
inline constexpr std::uint32_t kStallTail = 30;

/**
 * The order of a run's frames: warm-up (drawn, never measured), the measured frames, then when the
 * stall test is on, the one frame that stalls and a short tail. Windowed and headless runs both
 * step through it, so they measure the same frames.
 */
class Run {
 public:
  Run(Stress& stress, const Options& options);

  /** Draws the next frame and records it. */
  std::expected<FrameResult, std::string> step(const FrameGeometry& geometry, bool capture);

  /** True once every planned frame is drawn. A run with no plan (an open-ended window) never is. */
  bool finished() const { return total_ != 0 && records_.size() >= total_; }

  const std::vector<FrameRecord>& records() const { return records_; }
  std::uint64_t warmup() const { return warmup_; }
  std::uint64_t measured() const { return measured_; }
  /** The index of the frame that stalls, or none. */
  bool has_stall() const { return stall_index_ != 0; }
  std::uint64_t stall_index() const { return stall_index_; }

 private:
  Stress* stress_;
  std::vector<FrameRecord> records_;
  std::uint64_t warmup_ = 0;
  std::uint64_t measured_ = 0;
  std::uint64_t stall_index_ = 0;
  std::uint64_t total_ = 0;
};

}  // namespace scx::stress_daw
