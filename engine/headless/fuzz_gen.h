#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <utility>
#include <vector>

#include "fuzz_batch.h"
#include "fuzz_rng.h"
#include "scx/tree/schema.h"
#include "scx/tree/tree.h"

namespace scx::fuzz {

enum class Kind : std::uint8_t { kView, kTextElement, kTextNode, kTextInput };

/** A node the writer's model believes is alive. */
struct Entry {
  tree::NodeId id = 0;
  Kind kind = Kind::kView;
};

static_assert(sizeof(Entry) == 8);

/**
 * The three ways the fuzzer makes a batch (Phase 2 M1): random words, well-framed ops with random
 * arguments, and a model writer's valid batch with a few words changed. The model is the tree
 * itself, read at the start of the batch, plus what the batch has made so far. Every draw comes
 * from the batch's Rng, in an order the language fixes (braced lists, separate statements), so one
 * seed gives one batch on every compiler.
 */
class Generator {
 public:
  Generator();

  /** Words with no structure, loose op headers, and framed ops whose arguments are all noise. */
  void random_words(Rng& rng, Batch& batch, const tree::Tree& tree);

  /** Ops with the right word counts whose arguments are sometimes wrong. */
  void framed(Rng& rng, Batch& batch, const tree::Tree& tree);

  /** A batch a correct writer could send, and in about half of the cases a few words changed. */
  void modeled(Rng& rng, Batch& batch, const tree::Tree& tree);

 private:
  using Emit = void (Generator::*)();

  void begin(Rng& rng, Batch& batch, const tree::Tree& tree, std::uint32_t bad_percent);
  Segment& current();
  void put(tree::Opcode opcode, std::initializer_list<std::uint32_t> args);
  void maybe_split(std::uint32_t percent);
  void finish(std::uint32_t commit_percent);

  // The model.
  tree::NodeId any_id();
  tree::NodeId wrong_id();
  tree::NodeId pick_id();
  tree::NodeId pick_kind(Kind kind);
  Entry movable_entry();
  tree::NodeId new_id();
  tree::NodeId pick_parent(Kind child);
  tree::NodeId pick_before(tree::NodeId parent, tree::NodeId child);
  void add(tree::NodeId id, Kind kind);
  void forget(tree::NodeId id);
  std::uint32_t seq();

  // Values.
  std::uint32_t interesting();
  std::uint32_t f32_bits(const tree::PropInfo& info);
  std::uint32_t bad_float();
  std::uint32_t enum_value(const tree::PropInfo& info);
  std::uint32_t prop_word(const tree::PropInfo& info);
  const tree::PropInfo& pick_prop(const std::vector<const tree::PropInfo*>& list);
  std::uint32_t any_bits(const tree::PropInfo& info);
  std::pair<std::uint32_t, std::uint32_t> text();
  std::pair<std::uint32_t, std::uint32_t> bad_text(Segment& segment, std::uint32_t offset);
  void append_text(Segment& segment);

  // One op each, in opcode order (op_for indexes by opcode).
  void op_create();
  void op_create_text();
  void op_destroy();
  void op_insert();
  void op_remove();
  void op_set_f32();
  void op_set_u32();
  void op_set_color();
  void op_set_str();
  void op_style_block();
  void op_unset();
  void op_set_text();
  void op_listen();
  void op_bind_live();
  void op_animate();
  void op_command();
  void op_commit();

  // Bigger steps of a model writer.
  void grow();
  void grow_text(tree::NodeId element);
  void step();

  // Noise and changes.
  void noise_segment(Segment& segment);
  void loose_words(Segment& segment);
  void framed_noise(Segment& segment);
  void lie(Segment& segment);
  void mutate();
  void collect_starts(const Segment& segment);
  Segment& pick_segment();
  void m_word();
  void m_flip();
  void m_count();
  void m_opcode();
  void m_truncate();
  void m_append();
  void m_lie();
  void m_string();
  void m_chunk_commit();
  void m_duplicate();
  void m_seq();

  Rng* rng_ = nullptr;
  Batch* batch_ = nullptr;
  const tree::Tree* tree_ = nullptr;
  std::uint32_t bad_percent_ = 0;
  std::uint32_t fresh_ = 2;
  std::uint32_t next_seq_ = 1;
  std::vector<Entry> entries_;
  std::vector<tree::NodeId> free_;
  std::vector<std::uint32_t> starts_;
  std::array<std::vector<const tree::PropInfo*>, 5> by_kind_;
  std::vector<const tree::PropInfo*> u32_props_;
  std::vector<const tree::PropInfo*> live_props_;
};

}  // namespace scx::fuzz
