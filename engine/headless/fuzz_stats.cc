#include "fuzz_stats.h"

#include <string_view>

#include "scx/core/nth.h"
#include "scx/tree/schema.h"

namespace scx::fuzz {

namespace {

constexpr std::array<std::string_view, kGeneratorCount> kGeneratorNames = {
    "random_words",
    "framed",
    "modeled",
    "flood",
};

class Json {
 public:
  void open(std::string_view name) {
    key(name);
    out_ += '{';
    first_ = true;
  }

  void close() {
    out_ += '}';
    first_ = false;
  }

  void number(std::string_view name, std::uint64_t value) {
    key(name);
    out_ += std::to_string(value);
  }

  void text(std::string_view name, std::string_view value) {
    key(name);
    out_ += '"';
    out_ += value;
    out_ += '"';
  }

  void raw(std::string_view name, std::string_view value) {
    key(name);
    out_ += value;
  }

  std::string finish() {
    out_ += "}\n";

    return std::move(out_);
  }

  Json() : out_("{") {}

 private:
  void key(std::string_view name) {
    if (!first_) out_ += ',';
    first_ = false;
    out_ += '"';
    out_ += name;
    out_ += "\":";
  }

  std::string out_;
  bool first_ = true;
};

/** The share as four decimals from integers, so no machine formats a float differently. */
std::string share(std::uint64_t part, std::uint64_t whole) {
  const std::uint64_t scaled = whole == 0 ? 0 : (part * 10000) / whole;
  std::string tail = std::to_string(scaled % 10000);

  tail.insert(0, 4 - tail.size(), '0');

  return std::to_string(scaled / 10000) + "." + tail;
}

void write_reasons(Json& json, const Stats& stats) {
  json.open("reasons");

  for (std::size_t reason = 1; reason < kReasonCount; ++reason) {
    json.number(tree::reason_name(static_cast<tree::Reason>(reason)), nth(stats.reasons, reason));
  }

  json.close();
}

void write_opcodes(Json& json, const Stats& stats) {
  json.open("opcodes");

  for (const tree::OpInfo& info : tree::kOpInfos) {
    const auto at = static_cast<std::size_t>(info.opcode);

    json.open(info.name);
    json.number("seen", nth(stats.seen, at));
    json.number("applied", nth(stats.applied_ops, at));
    json.close();
  }

  json.close();
}

void write_counts(Json& json, const Stats& stats) {
  json.open("generators");

  for (std::size_t at = 0; at < kGeneratorCount; ++at) {
    json.number(nth(kGeneratorNames, at), nth(stats.generators, at));
  }

  json.close();
  json.open("chunks");
  json.number("flushed", stats.chunks_flushed);
  json.number("refused", stats.chunks_refused);
  json.number("limitWords", tree::kMaxPendingChunkWords);
  json.number("peakPendingWords", stats.peak_pending_words);
  json.close();
  json.open("events");
  json.number("drains", stats.drains);
  json.number("accepted", stats.drains_accepted);
  json.number("refused", stats.drains_refused);
  json.close();
  json.open("checks");
  json.number("invariants", stats.invariant_checks);
  json.number("unchanged", stats.unchanged_checks);
  json.number("layoutFrames", stats.layout_frames);
  json.close();
}

}  // namespace

std::string report_json(const RunInfo& info, const Stats& stats) {
  Json json;

  json.number("seed", info.seed);
  json.number("batches", info.batches);
  json.number("layoutEvery", info.layout_every);
  json.raw("damageCheck", info.damage_check ? "true" : "false");
  json.open("status");
  json.number("applied", stats.applied);
  json.number("pending", stats.pending);
  json.number("rejected", stats.rejected);
  json.close();
  json.raw("appliedShare", share(stats.applied, info.batches));
  write_reasons(json, stats);
  write_opcodes(json, stats);
  write_counts(json, stats);
  json.open("tree");
  json.number("peakNodes", stats.peak_nodes);
  json.number("finalNodes", info.final_nodes);
  json.number("peakBatchWords", stats.peak_batch_words);
  json.number("restarts", stats.restarts);
  json.close();
  json.text("finalHash", info.final_hash);
  json.text("layoutHash", info.layout_hash);
  json.number("wallMs", info.wall_ms);

  return json.finish();
}

}  // namespace scx::fuzz
