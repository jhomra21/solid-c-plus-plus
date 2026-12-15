#include "bench.h"

#include <algorithm>
#include <format>
#include <functional>
#include <utility>

#include "scx/core/stats.h"

namespace scx::detail {

namespace {

constexpr double kNsPerMs = 1e6;

/** What the "work" stage is (D-46). The same words as stress-daw's perf.json. */
constexpr const char* kWorkDefinition =
    "frame minus acquire and present: layout, paint, damage, record and submit, with the wait for "
    "the display (acquire, present, vsync) excluded; frame is reported next to it";

using Pick = std::function<double(const BenchFrame&)>;

std::string summary_json(std::span<const BenchFrame> frames, const Pick& pick, double divisor) {
  std::vector<double> values;

  values.reserve(frames.size());

  for (const BenchFrame& frame : frames) values.push_back(pick(frame) / divisor);

  return to_json(summarize(std::move(values)));
}

std::string stages_json(std::span<const BenchFrame> frames) {
  const std::vector<std::pair<const char*, Pick>> stages{
      {"frame", [](const BenchFrame& f) { return static_cast<double>(f.frame_ns); }},
      {"work", [](const BenchFrame& f) { return static_cast<double>(f.work_ns()); }},
      {"apply", [](const BenchFrame& f) { return static_cast<double>(f.apply_ns); }},
      {"layout", [](const BenchFrame& f) { return static_cast<double>(f.layout_ns); }},
      {"paint", [](const BenchFrame& f) { return static_cast<double>(f.paint_ns); }},
      {"damage", [](const BenchFrame& f) { return static_cast<double>(f.damage_ns); }},
      {"render", [](const BenchFrame& f) { return static_cast<double>(f.render_ns); }},
      {"acquire", [](const BenchFrame& f) { return static_cast<double>(f.acquire_ns); }},
      {"record", [](const BenchFrame& f) { return static_cast<double>(f.record_ns); }},
      {"submit", [](const BenchFrame& f) { return static_cast<double>(f.submit_ns); }},
      {"present", [](const BenchFrame& f) { return static_cast<double>(f.present_ns); }},
  };

  std::string json;
  const char* separator = "";

  for (const auto& [name, pick] : stages) {
    json += std::format(R"({}"{}":{})", separator, name, summary_json(frames, pick, kNsPerMs));
    separator = ",";
  }

  return json;
}

/** The share of the frames that satisfy `test`. */
double share(std::span<const BenchFrame> frames,
             const std::function<bool(const BenchFrame&)>& test) {
  if (frames.empty()) return 0;
  const auto hits = std::ranges::count_if(frames, test);

  return static_cast<double>(hits) / static_cast<double>(frames.size());
}

/** How the batch was made, as shares of the frames (tree::BatchHow: 1 rebuilt, 2 patched, 3
 * reused). */
std::string batch_json(std::span<const BenchFrame> frames) {
  const auto how = [&frames](std::uint32_t wanted) {
    return share(frames, [wanted](const BenchFrame& f) { return f.batch_how == wanted; });
  };

  return std::format(R"({{"reused":{},"patched":{},"rebuilt":{}}})", how(3), how(2), how(1));
}

std::string damage_json(std::span<const BenchFrame> frames, const tree::PixelRect& last,
                        bool check) {
  const auto mode = [&frames](DamageMode wanted) {
    return share(frames, [wanted](const BenchFrame& f) {
      return f.damage_mode == static_cast<std::uint32_t>(wanted);
    });
  };

  return std::format(
      R"({{"lastFrame":[{},{},{},{}],"mode":{{"incremental":{},"full":{},"whole":{}}},)"
      R"("marked":{},"comparedItems":{},"check":{}}})",
      last.x, last.y, last.width, last.height, mode(DamageMode::kIncremental),
      mode(DamageMode::kFull), mode(DamageMode::kWhole),
      summary_json(
          frames, [](const BenchFrame& f) { return static_cast<double>(f.marked); }, 1),
      summary_json(
          frames, [](const BenchFrame& f) { return static_cast<double>(f.compared); }, 1),
      check);
}

std::string paint_json(std::span<const BenchFrame> frames) {
  const auto count = [&frames](const Pick& pick) { return summary_json(frames, pick, 1); };

  return std::format(
      R"({{"visited":{},"culled":{},"emitted":{},"skipped":{},"skippedNodes":{},"glyphs":{},)"
      R"("runsBefore":{},"runsAfter":{},"batched":{},"batchMs":{},"batch":{}}})",
      count([](const BenchFrame& f) { return static_cast<double>(f.visited); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.culled); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.emitted); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.skipped); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.skipped_nodes); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.glyphs); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.runs_before); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.runs_after); }),
      count([](const BenchFrame& f) { return static_cast<double>(f.batched); }),
      summary_json(
          frames, [](const BenchFrame& f) { return static_cast<double>(f.batch_ns); }, kNsPerMs),
      batch_json(frames));
}

/** The same shape as stress-daw's allocsPerFrame: all frames, and the first and last quarter. */
std::string allocs_json(std::span<const BenchFrame> frames, bool counted) {
  if (!counted) return R"({"counter":"none"})";
  const Pick pick = [](const BenchFrame& f) { return static_cast<double>(f.allocs); };
  const std::size_t quarter = frames.size() / 4;

  return std::format(
      R"({{"counter":"operator new calls on the frame thread","all":{},"firstQuarter":{},"lastQuarter":{}}})",
      summary_json(frames, pick, 1), summary_json(frames.first(quarter), pick, 1),
      summary_json(frames.last(quarter), pick, 1));
}

std::string escape(const std::string& text) {
  std::string out;

  for (const char c : text) {
    if (c == '"' || c == '\\') out += '\\';
    out += c;
  }

  return out;
}

}  // namespace

Bench::Bench(std::uint32_t warmup, std::uint32_t measured) : warmup_(warmup), measured_(measured) {
  frames_.reserve(static_cast<std::size_t>(warmup) + measured);
}

std::span<const BenchFrame> Bench::measured() const {
  const std::size_t first = std::min<std::size_t>(warmup_, frames_.size());
  const std::size_t count = std::min<std::size_t>(measured_, frames_.size() - first);

  return std::span<const BenchFrame>(frames_).subspan(first, count);
}

std::string Bench::json(const BenchMeta& meta) const {
  const auto frames = measured();

  return std::format(
      R"({{"type":"scx-bench","app":"{}","backend":"{}","adapter":"{}","nodes":{},"pixels":[{},{}],"scale":{},)"
      R"("clock":"{}","warmup":{},"measured":{},"workDefinition":"{}","ms":{{{}}},"paint":{},"allocsPerFrame":{},)"
      R"("damage":{},"edit":{{"mode":"{}","count":{},"targets":{}}}}})",
      escape(meta.app), escape(meta.backend), escape(meta.adapter), meta.nodes, meta.pixels.width,
      meta.pixels.height, meta.scale, meta.warm_clock ? "warm" : "quiet", warmup_, frames.size(),
      kWorkDefinition, stages_json(frames), paint_json(frames),
      allocs_json(frames, meta.allocations_counted),
      damage_json(frames, meta.last_damage, meta.check), escape(meta.edit), meta.edit_count,
      meta.edit_targets);
}

}  // namespace scx::detail
