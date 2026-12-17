#include "fuzz_run.h"

#include <algorithm>
#include <utility>

#include "fuzz_hash.h"
#include "scx/core/nth.h"
#include "scx/tree/dump.h"

namespace scx::fuzz {

namespace {

constexpr std::uint64_t kFloodEvery = 2500;
constexpr std::uint64_t kFloodAt = 1249;
constexpr std::uint32_t kSlotLimit = 4096;
constexpr std::uint32_t kSeqLimit = 0x80000000U;
constexpr float kViewWidth = 640;
constexpr float kViewHeight = 400;
constexpr std::uint64_t kEventSalt = 0xE7E47B1D5A3C9F01ULL;

std::size_t generator_of(std::uint32_t pick) {
  if (pick < 10) return 0;

  return pick < 40 ? 1 : 2;
}

}  // namespace

Fuzzer::Fuzzer(const Options& options, text::FontEngine& font)
    : options_(options), font_(&font), event_buffer_(8) {
  reset();
}

void Fuzzer::reset() {
  document_ = std::make_unique<tree::Document>();
  retained_ = std::make_unique<tree::RetainedPaint>(tree::BatchMode::kOn, options_.damage_check);
  hash_ = tree_hash(document_->tree(), true);
}

std::string Fuzzer::run(std::uint64_t count) {
  for (std::uint64_t index = 0; index < count; ++index) {
    if (std::string bad = step(index); !bad.empty()) {
      failed_ = index;

      return bad;
    }
  }

  return {};
}

Played Fuzzer::generate(Rng& rng, std::uint64_t index) {
  if (index % kFloodEvery == kFloodAt) {
    ++nth(stats_.generators, 3);

    return flood(*document_, rng, scratch_, (index / kFloodEvery) % 2 == 0);
  }

  const std::uint32_t pick = rng.below(100);
  const tree::Tree& tree = document_->tree();

  if (pick < 10) {
    generator_.random_words(rng, batch_, tree);
  } else if (pick < 40) {
    generator_.framed(rng, batch_, tree);
  } else {
    generator_.modeled(rng, batch_, tree);
  }

  ++nth(stats_.generators, generator_of(pick));

  std::size_t words = 0;

  for (std::size_t at = 0; at < batch_.size(); ++at)
    words += batch_.at(at).ops.size() + tree::kHeaderWords;
  stats_.peak_batch_words = std::max(stats_.peak_batch_words, words);

  return play(*document_, batch_, scratch_);
}

void Fuzzer::count_ops(const tree::ApplyResult& result) {
  const bool applied = result.status == tree::ApplyStatus::kApplied;

  for (std::size_t op = 1; op < kOpcodeCount; ++op) {
    nth(stats_.seen, op) += nth(result.stats.by_opcode, op);

    if (applied) nth(stats_.applied_ops, op) += nth(result.stats.by_opcode, op);
  }
}

/** Applied: the tree must be sound and becomes the new baseline. Anything else: it must be what it
 * was. */
std::string Fuzzer::settle(const tree::ApplyResult& result) {
  const tree::Tree& tree = document_->tree();

  if (result.status == tree::ApplyStatus::kApplied) {
    ++stats_.applied;

    if (const std::string bad = tree.check_invariants(); !bad.empty()) {
      return "the tree broke an invariant: " + bad;
    }

    ++stats_.invariant_checks;
    hash_ = tree_hash(tree, true);

    return {};
  }

  ++(result.status == tree::ApplyStatus::kPending ? stats_.pending : stats_.rejected);
  ++stats_.unchanged_checks;

  if (tree_hash(tree, true) != hash_) {
    return std::string("a batch the engine ") +
           (result.status == tree::ApplyStatus::kPending ? "left pending" : "rejected") + " (" +
           std::string(tree::reason_name(result.reason)) + ") changed the tree";
  }

  return {};
}

std::string Fuzzer::account(const Played& played) {
  stats_.chunks_flushed += played.chunks_flushed;
  stats_.chunks_refused += played.chunks_refused;
  stats_.peak_pending_words = std::max(stats_.peak_pending_words, played.peak_pending_words);

  if (played.result.reason != tree::Reason::kNone)
    ++nth(stats_.reasons, static_cast<std::size_t>(played.result.reason));
  count_ops(played.result);

  std::string bad = settle(played.result);

  stats_.peak_nodes = std::max(stats_.peak_nodes, document_->tree().node_count());

  return bad;
}

/** Layout and paint without a GPU, then the damage check and the batching check of the checking
 * mode. */
std::string Fuzzer::frame() {
  const PixelSize viewport{
      .width = static_cast<std::uint32_t>(kViewWidth),
      .height = static_cast<std::uint32_t>(kViewHeight),
  };

  document_->update_layout(*font_, kViewWidth, kViewHeight);
  retained_->paint(*document_, *font_, viewport, 1.0F, Color{}, true);
  const tree::PixelRect damage = retained_->compare();
  std::string bad = retained_->check();

  if (bad.empty() && !damage.empty()) {
    retained_->scene();
    bad = retained_->check_scene();
  }

  retained_->keep();
  hash_ = tree_hash(document_->tree(), true);
  ++stats_.layout_frames;

  return bad.empty() ? bad : "layout or paint: " + bad;
}

std::string Fuzzer::events(std::uint64_t index) {
  Rng rng(mix(options_.seed ^ kEventSalt, index));
  std::string bad = drain_fuzz(event_buffer_, rng, event_counts_);

  stats_.drains = event_counts_.drains;
  stats_.drains_accepted = event_counts_.accepted;
  stats_.drains_refused = event_counts_.refused;

  return bad;
}

void Fuzzer::restart_if_needed() {
  const tree::Tree& tree = document_->tree();

  if (tree.slot_count() <= kSlotLimit && tree.frame_seq() < kSeqLimit) return;
  ++stats_.restarts;
  reset();
}

std::string Fuzzer::step(std::uint64_t index) {
  Rng rng(mix(options_.seed, index));

  if (std::string bad = account(generate(rng, index)); !bad.empty()) return bad;

  if (options_.crash_at == index) return "planted failure (--self-test-crash)";

  if ((index + 1) % options_.layout_every == 0) {
    if (std::string bad = frame(); !bad.empty()) return bad;
  }

  if (index % 4 == 3) {
    if (std::string bad = events(index); !bad.empty()) return bad;
  }

  restart_if_needed();

  return {};
}

std::string Fuzzer::final_hash() const { return hex16(tree_hash(document_->tree(), false)); }

std::string Fuzzer::layout_hash() {
  document_->update_layout(*font_, kViewWidth, kViewHeight);

  return hex16(tree_hash(document_->tree(), true));
}

std::string Fuzzer::tree_json() {
  document_->update_layout(*font_, kViewWidth, kViewHeight);

  return tree::dump_json(document_->tree());
}

}  // namespace scx::fuzz
