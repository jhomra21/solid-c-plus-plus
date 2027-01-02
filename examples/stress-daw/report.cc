#include "report.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <format>
#include <functional>
#include <span>
#include <vector>

#include "scx/core/nth.h"
#include "scx/core/stats.h"
#include "scx/js/backend.h"
#include "scx/tree/builder.h"
#include "scx/tree/reason.h"

namespace scx::stress_daw {

namespace {

constexpr double kNsPerMs = 1e6;

/** What the "work" stage is (D-46). The frame-time limits are checked against it, not "frame". */
constexpr const char* kWorkDefinition =
    "frame minus acquire and present: JS, apply, layout, paint, record and submit, with the wait "
    "for the display (acquire, present, vsync) excluded; frame is reported next to it";

using Pick = std::function<double(const FrameRecord&)>;

std::string stage_json(std::span<const FrameRecord> frames, const Pick& pick) {
  std::vector<double> values;

  values.reserve(frames.size());

  for (const FrameRecord& frame : frames) values.push_back(pick(frame) / kNsPerMs);

  return to_json(summarize(std::move(values)));
}

std::span<const FrameRecord> measured_frames(const Run& run) {
  const auto& all = run.records();
  const std::size_t first = std::min<std::size_t>(run.warmup(), all.size());
  const std::size_t count = std::min<std::size_t>(run.measured(), all.size() - first);

  return std::span<const FrameRecord>(all).subspan(first, count);
}

std::string stages_json(std::span<const FrameRecord> frames) {
  const std::vector<std::pair<const char*, Pick>> stages{
      {"frame", [](const FrameRecord& f) { return static_cast<double>(f.frame_ns()); }},
      {"work", [](const FrameRecord& f) { return static_cast<double>(f.work_ns()); }},
      {"tick", [](const FrameRecord& f) { return static_cast<double>(f.tick_ns); }},
      {"js", [](const FrameRecord& f) { return static_cast<double>(f.js_ns); }},
      {"apply", [](const FrameRecord& f) { return static_cast<double>(f.apply_ns); }},
      {"layout", [](const FrameRecord& f) { return static_cast<double>(f.layout_ns); }},
      {"paint", [](const FrameRecord& f) { return static_cast<double>(f.paint_ns); }},
      {"render", [](const FrameRecord& f) { return static_cast<double>(f.render_ns); }},
      {"acquire", [](const FrameRecord& f) { return static_cast<double>(f.acquire_ns); }},
      {"record", [](const FrameRecord& f) { return static_cast<double>(f.record_ns); }},
      {"submit", [](const FrameRecord& f) { return static_cast<double>(f.submit_ns); }},
      {"present", [](const FrameRecord& f) { return static_cast<double>(f.present_ns); }},
  };

  std::string json;
  const char* separator = "";

  for (const auto& [name, pick] : stages) {
    json += std::format(R"({}"{}":{})", separator, name, stage_json(frames, pick));
    separator = ",";
  }

  return json;
}

/** Summary of a per-frame count, with no unit conversion. */
std::string count_json(std::span<const FrameRecord> frames,
                       const std::function<double(const FrameRecord&)>& pick) {
  std::vector<double> values;

  values.reserve(frames.size());

  for (const FrameRecord& frame : frames) values.push_back(pick(frame));

  return to_json(summarize(std::move(values)));
}

/** What paint did per frame: nodes walked, skipped as off-window, drawn, and glyph instances. */
std::string paint_json(const Options& options, std::span<const FrameRecord> frames) {
  return std::format(
      R"({{"cull":{},"visited":{},"culled":{},"emitted":{},"skipped":{},"skippedNodes":{},"glyphs":{},)"
      R"("runsBefore":{},"runsAfter":{},"batched":{},"batchMs":{}}})",
      options.cull,
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.visited); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.culled); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.emitted); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.skipped); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.skipped_nodes); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.glyphs); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.runs_before); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.runs_after); }),
      count_json(frames, [](const FrameRecord& f) { return static_cast<double>(f.batched); }),
      count_json(frames,
                 [](const FrameRecord& f) { return static_cast<double>(f.batch_ns) / 1e6; }));
}

/**
 * The text cache over the measured frames (hits and misses are lookups, a miss is one shaping),
 * its size at the end and its largest size in them, then the totals since the process started.
 */
std::string text_json(const Options& options, const Stress& stress,
                      std::span<const FrameRecord> frames) {
  std::uint64_t hits = 0;
  std::uint64_t misses = 0;
  std::uint64_t evictions = 0;
  std::uint64_t resets = 0;
  std::uint64_t most_misses = 0;
  std::uint64_t most_bytes = 0;

  for (const FrameRecord& frame : frames) {
    hits += frame.text_hits;
    misses += frame.text_misses;
    evictions += frame.text_evictions;
    resets += frame.atlas_resets;
    most_misses = std::max(most_misses, frame.text_misses);
    most_bytes = std::max(most_bytes, frame.text_bytes);
  }

  const text::TextCacheStats total = stress.font().cache_stats();

  return std::format(
      R"({{"budgetBytes":{},"atlasSide":{},"measured":{{"hits":{},"misses":{},"evictions":{},)"
      R"("atlasResets":{},"missesPerFrameMax":{},"bytesMax":{}}},)"
      R"("total":{{"hits":{},"misses":{},"evictions":{},"atlasResets":{},"entries":{},"bytes":{}}}}})",
      total.budget_bytes, options.atlas_side, hits, misses, evictions, resets, most_misses,
      most_bytes, total.hits, total.misses, total.evictions, total.atlas_resets, total.entries,
      total.bytes);
}

/** Yoga's work over the measured frames, then since the process started. */
std::string layout_json(const Stress& stress, std::span<const FrameRecord> frames) {
  std::uint64_t passes = 0;
  std::uint64_t measures = 0;

  for (const FrameRecord& frame : frames) {
    passes += frame.layout_passes;
    measures += frame.layout_measures;
  }

  const tree::LayoutStats& total = stress.document().layout_stats();

  return std::format(
      R"({{"measured":{{"passes":{},"measures":{}}},"total":{{"passes":{},"measures":{}}}}})",
      passes, measures, total.passes, total.measures);
}

/**
 * Allocations per frame (D-58 F) over the measured frames, and over the first and the last quarter
 * of them. The steady-state E2E compares the quarters: a frame that keeps a buffer of its own
 * makes the same number of allocations every time, and one that leaks or regrows makes more.
 */
std::string allocs_json(std::span<const FrameRecord> frames) {
  const auto pick = [](const FrameRecord& f) { return static_cast<double>(f.allocs); };
  const std::size_t quarter = frames.size() / 4;

  return std::format(
      R"({{"counter":"operator new calls on the frame thread","all":{},"firstQuarter":{},"lastQuarter":{}}})",
      count_json(frames, pick), count_json(frames.first(quarter), pick),
      count_json(frames.last(quarter), pick));
}

std::string entries_json(std::span<const FrameRecord> frames) {
  std::uint64_t total = 0;
  std::uint64_t most = 0;
  std::uint64_t least = frames.empty() ? 0 : frames.front().js_entries;

  for (const FrameRecord& frame : frames) {
    total += frame.js_entries;
    most = std::max(most, frame.js_entries);
    least = std::min(least, frame.js_entries);
  }

  return std::format(R"({{"total":{},"perFrameMin":{},"perFrameMax":{}}})", total, least, most);
}

/** Frames whose meter or playhead did not move since the one before, the stalls' own symptom. */
std::size_t repeated_frames(std::span<const FrameRecord> frames) {
  std::size_t repeats = 0;

  for (std::size_t at = 1; at < frames.size(); ++at) {
    if (nth(frames, at).playhead == nth(frames, at - 1).playhead) ++repeats;
  }

  return repeats;
}

/**
 * The stall from the frames' own steady_clock stamps: the longest time between two presented
 * frames, and the stalled frame's index. Meters and playhead are frozen from the end of the frame
 * before it (the last one the viewer saw move) to the end of the stalled frame.
 */
std::string stall_json(const Options& options, const Run& run) {
  const auto& all = run.records();
  const std::uint64_t at = run.stall_index();

  if (!run.has_stall() || at == 0 || at >= all.size()) return "null";
  const FrameRecord& before = nth(all, at - 1);
  const FrameRecord& stalled = nth(all, at);
  const double freeze_ms = static_cast<double>(stalled.end_ns - before.end_ns) / kNsPerMs;
  const double stalled_ms = static_cast<double>(stalled.frame_ns()) / kNsPerMs;
  const double js_ms = static_cast<double>(stalled.js_ns) / kNsPerMs;
  double longest_other = 0;

  for (std::size_t index = 1; index < all.size(); ++index) {
    if (index == at) continue;
    longest_other = std::max(
        longest_other,
        static_cast<double>(nth(all, index).end_ns - nth(all, index - 1).end_ns) / kNsPerMs);
  }

  const bool resumed = all.size() > at + 1 && nth(all, at + 1).playhead != stalled.playhead;

  return std::format(
      R"({{"requestedMs":{},"frameIndex":{},"freezeMs":{:.3f},"stalledFrameMs":{:.3f},)"
      R"("jsInStalledFrameMs":{:.3f},"longestOtherGapMs":{:.3f},"resumed":{},"clock":"steady_clock"}})",
      options.stall_ms, at, freeze_ms, stalled_ms, js_ms, longest_other, resumed);
}

/** An acquire this long is not vsync back-pressure (one refresh is 8 to 17 ms). */
constexpr double kSlowAcquireMs = 100.0;

/**
 * The slowest acquire over every frame drawn, warm-up included (the percentiles cover only the
 * measured ones), with its index and its time since the first frame started, and the number of
 * frames over kSlowAcquireMs.
 */
std::string acquire_all_json(const Run& run) {
  const auto& all = run.records();

  if (all.empty()) return "null";
  const FrameRecord* worst = &all.front();
  std::size_t slow = 0;

  for (const FrameRecord& frame : all) {
    if (frame.acquire_ns > worst->acquire_ns) worst = &frame;

    if (static_cast<double>(frame.acquire_ns) / kNsPerMs > kSlowAcquireMs) ++slow;
  }

  return std::format(
      R"({{"frames":{},"maxMs":{:.3f},"maxFrameIndex":{},"maxAtMsSinceFirstFrame":{:.3f},"overSlowThreshold":{},"slowThresholdMs":{:.0f}}})",
      all.size(), static_cast<double>(worst->acquire_ns) / kNsPerMs, worst->index,
      static_cast<double>(worst->start_ns - all.front().start_ns) / kNsPerMs, slow, kSlowAcquireMs);
}

std::string batch_json(const BatchResult* batch) {
  if (batch == nullptr) return "null";

  return std::format(
      R"({{"ops":{},"runs":{},"applied":{},"refusal":"{}","medianMs":{:.4f},"p95Ms":{:.4f},"maxMs":{:.4f}}})",
      batch->ops, batch->runs, batch->applied, batch->refusal, batch->median_ms, batch->p95_ms,
      batch->max_ms);
}

/** How the surface presented: Fifo unless SCX_PRESENT_MODE named another (engine/gpu device.cc). */
std::string present_mode(bool windowed) {
  if (!windowed) return "none";
  const char* named = std::getenv("SCX_PRESENT_MODE");

  return named == nullptr || *named == '\0' ? "fifo" : named;
}

std::string refusal_of(const tree::ApplyResult& result) {
  return std::string(tree::reason_name(result.reason)) + ": " + result.detail;
}

/** The ids of the 10,000 leaf views in a document built by measure_batch. */
std::vector<tree::NodeId> leaf_ids(const tree::Tree& tree) {
  std::vector<tree::NodeId> ids;

  for (std::uint32_t index = 0; index < tree.slot_count(); ++index) {
    const tree::Node* node = tree.node(index);

    if (node != nullptr && node->parent != 0 && node->children.empty()) {
      ids.push_back(tree.id_of(index));
    }
  }

  return ids;
}

/** One run: the same op on every target with a new value, applied, and the time apply() took. */
double apply_once(tree::Document& document, std::span<const tree::NodeId> targets, float level,
                  BatchResult& result) {
  for (const tree::NodeId id : targets) {
    document.writer().set_f32(id, tree::PropId::kFillLevel, level);
  }

  const auto before = document.apply_time();
  const tree::ApplyResult applied = document.commit();

  result.applied = applied.status == tree::ApplyStatus::kApplied;

  if (!result.applied) result.refusal = refusal_of(applied);

  return static_cast<double>((document.apply_time() - before).count()) / kNsPerMs;
}

}  // namespace

BatchResult measure_batch() {
  tree::Document document;
  auto holder = tree::el().key("batch");

  for (std::uint32_t index = 0; index < kBatchOps; ++index) {
    holder = std::move(holder).child(tree::el().size(4, 4));
  }

  BatchResult result{.ops = kBatchOps, .runs = kBatchRuns};
  const tree::ApplyResult built = tree::build(document, holder);

  if (built.status != tree::ApplyStatus::kApplied) {
    result.refusal = refusal_of(built);

    return result;
  }

  const std::vector<tree::NodeId> targets = leaf_ids(document.tree());
  std::vector<double> times;

  result.applied = targets.size() == kBatchOps;

  for (std::uint32_t run = 0; run < kBatchRuns && result.applied; ++run) {
    times.push_back(apply_once(document, targets, run % 2 == 0 ? 0.25F : 0.75F, result));
  }

  const Summary summary = summarize(times);

  result.median_ms = summary.p50;
  result.p95_ms = summary.p95;
  result.max_ms = summary.max;

  return result;
}

std::string perf_json(const Options& options, const Stress& stress, const Run& run,
                      const BatchResult* batch, bool windowed) {
  const auto frames = measured_frames(run);
  const Observed& seen = stress.observed();

  return std::format(
      R"({{"type":"stress-daw-perf","variant":"{}","gpuBackend":"{}","adapter":"{}","uploadPath":"{}","uploadSlots":{},"uploadBusyFallbacks":{},"jsVersion":"{}",)"
      R"("mode":"{}","presentMode":"{}","clock":"{}","labels":{},"seed":{},"nodes":{},"warmupFrames":{},)"
      R"("measuredFrames":{},"repeatedPlayheadFrames":{},"errors":{},)"
      R"("observed":{{"playhead":{:.1f},"scrollX":{:.1f},"scrollY":{:.1f},"lowest":{:.1f}}},)"
      R"("extents":{{"playhead":{:.1f},"scrollX":{:.1f},"scrollY":{:.1f}}},)"
      R"("jsEntries":{},"workDefinition":"{}","ms":{{{}}},"acquireAll":{},"paint":{},"text":{},"layout":{},"allocsPerFrame":{},"batch":{},"stall":{}}})",
      options.live ? "live" : "signals", stress.renderer().adapter().backend,
      stress.renderer().adapter().description, stress.renderer().upload_path(),
      stress.renderer().upload_slots(), stress.renderer().upload_busy_fallbacks(),
      js::backend::version(), windowed ? "windowed" : "headless-offscreen", present_mode(windowed),
      options.warm() ? "warm" : "quiet", options.labels, options.seed,
      stress.document().tree().node_count(), run.warmup(), frames.size(), repeated_frames(frames),
      stress.error_count(), seen.playhead, seen.scroll_x, seen.scroll_y, seen.lowest,
      stress.extents().playhead, stress.extents().scroll_x, stress.extents().scroll_y,
      entries_json(frames), kWorkDefinition, stages_json(frames), acquire_all_json(run),
      paint_json(options, frames), text_json(options, stress, frames), layout_json(stress, frames),
      allocs_json(frames), batch_json(batch), stall_json(options, run));
}

}  // namespace scx::stress_daw
