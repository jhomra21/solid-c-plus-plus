#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "fuzz_batch.h"
#include "fuzz_flood.h"
#include "fuzz_gen.h"
#include "fuzz_stats.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"
#include "scx/tree/event_buffer.h"
#include "scx/tree/retained_paint.h"

namespace scx::fuzz {

struct Options {
  std::uint64_t seed = 0;
  std::uint64_t batches = 0;
  std::uint32_t layout_every = 1000;
  bool damage_check = true;
  /** Fails at this batch on purpose, to prove the repro files are written (--self-test-crash). */
  std::optional<std::uint64_t> crash_at;
};

/**
 * One run: batch after batch from the seed, each played into a Document the way a writer would,
 * with the engine's answer checked. The run is a pure function of the options; nothing reads a
 * clock or an address.
 */
class Fuzzer {
 public:
  Fuzzer(const Options& options, text::FontEngine& font);

  /** Runs batches 0 to count - 1 and stops at the first failure: its text, or empty when all held.
   */
  std::string run(std::uint64_t count);

  /** The batch that failed, valid after run() returned text. */
  std::uint64_t failed_batch() const { return failed_; }
  const Batch& last_batch() const { return batch_; }
  const Stats& stats() const { return stats_; }

  /** The tree hash without layout, which never depends on how a platform rounds. */
  std::string final_hash() const;
  /** Lays the tree out and hashes it with the rects. */
  std::string layout_hash();
  /** Lays the tree out and writes it as JSON. */
  std::string tree_json();
  std::uint32_t node_count() const { return document_->tree().node_count(); }

 private:
  std::string step(std::uint64_t index);
  Played generate(Rng& rng, std::uint64_t index);
  std::string account(const Played& played);
  std::string settle(const tree::ApplyResult& result);
  void count_ops(const tree::ApplyResult& result);
  std::string frame();
  std::string events(std::uint64_t index);
  void restart_if_needed();
  void reset();

  Options options_;
  text::FontEngine* font_;
  std::unique_ptr<tree::Document> document_;
  std::unique_ptr<tree::RetainedPaint> retained_;
  tree::EventBuffer event_buffer_;
  Generator generator_;
  Batch batch_;
  std::vector<std::uint32_t> scratch_;
  Stats stats_;
  EventCounts event_counts_;
  std::uint64_t hash_ = 0;
  std::uint64_t failed_ = 0;
};

}  // namespace scx::fuzz
