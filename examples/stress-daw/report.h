#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "options.h"
#include "run.h"
#include "stress.h"

namespace scx::stress_daw {

/** One 10,000-op batch, applied again and again. Times are milliseconds. */
struct BatchResult {
  std::uint32_t ops = 0;
  std::uint32_t runs = 0;
  double median_ms = 0;
  double p95_ms = 0;
  double max_ms = 0;
  bool applied = false;
  /** Why the batch was refused, when it was. */
  std::string refusal;
};

inline constexpr std::uint32_t kBatchOps = 10000;
inline constexpr std::uint32_t kBatchRuns = 50;

/**
 * Applies a batch of 10,000 SET_F32 ops (fill_level, a paint-only prop) 50 times to a document of
 * 10,000 views and times Document::apply() itself, in C++. The values change every run, so no op is
 * a no-op. It uses its own document because the scene's writer is JS's: C++ frame numbers would
 * collide with the ones JS commits.
 */
BatchResult measure_batch();

/** The perf.json text: the measured frames split by stage, the batch, the stall and the checks. */
std::string perf_json(const Options& options, const Stress& stress, const Run& run,
                      const BatchResult* batch, bool windowed);

}  // namespace scx::stress_daw
