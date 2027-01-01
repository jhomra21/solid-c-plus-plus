#include "fuzz_gen.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <limits>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/tree/op_buffer.h"

namespace scx::fuzz {

using tree::Opcode;

namespace {

/** The model stops growing the tree here, so a long run holds a steady size (D-58 F). */
constexpr std::uint32_t kSoftCap = 500;

constexpr std::array<std::string_view, 8> kPieces = {
    "a",   "Hello",      " ", "caf\xC3\xA9", "\xE6\x97\xA5\xE6\x9C\xAC", "\xF0\x9F\x98\x80",
    "x y", "0123456789",
};

constexpr std::array<std::string_view, 6> kBadUtf8 = {
    "\xFF", "\xC0\x80", "\xED\xA0\x80", "\xF4\x90\x80\x80", "\xE2\x82", "\x80",
};

constexpr std::array<std::uint32_t, 7> kSpecial = {
    0, 1, 0xFFFFFFFFU, 0x80000000U, 0x7FC00000U, 0x7F800000U, 0xBF800000U,
};

constexpr std::size_t kF32 = static_cast<std::size_t>(tree::PropKind::kF32);
constexpr std::size_t kEnum = static_cast<std::size_t>(tree::PropKind::kEnum);
constexpr std::size_t kColor = static_cast<std::size_t>(tree::PropKind::kColor);
constexpr std::size_t kStr = static_cast<std::size_t>(tree::PropKind::kStr);

Kind kind_of(const tree::Node& node) {
  if (node.is_text_node) return Kind::kTextNode;

  if (node.type == tree::ElementType::kTextInput) return Kind::kTextInput;

  return node.type == tree::ElementType::kText ? Kind::kTextElement : Kind::kView;
}

/** One new element: mostly views, which alone take element children. */
Kind element_kind(Rng& rng) {
  const std::uint32_t roll = rng.below(100);

  if (roll < 15) return Kind::kTextElement;

  return roll < 22 ? Kind::kTextInput : Kind::kView;
}

std::uint32_t element_type(Kind kind) {
  if (kind == Kind::kTextElement) return static_cast<std::uint32_t>(tree::ElementType::kText);

  if (kind == Kind::kTextInput) return static_cast<std::uint32_t>(tree::ElementType::kTextInput);

  return static_cast<std::uint32_t>(tree::ElementType::kView);
}

struct Step {
  std::uint32_t weight;
  void (Generator::*run)();
};

}  // namespace

Generator::Generator() {
  for (const tree::PropInfo& info : tree::kPropInfos) {
    nth(by_kind_, static_cast<std::size_t>(info.kind)).push_back(&info);

    if (info.kind == tree::PropKind::kEnum || info.kind == tree::PropKind::kU32) {
      u32_props_.push_back(&info);
    }

    if (info.kind == tree::PropKind::kF32 && !info.layout) live_props_.push_back(&info);
  }
}

void Generator::begin(Rng& rng, Batch& batch, const tree::Tree& tree, std::uint32_t bad_percent) {
  rng_ = &rng;
  batch_ = &batch;
  tree_ = &tree;
  bad_percent_ = bad_percent;
  batch.clear();
  batch.open();
  entries_.clear();
  free_.clear();

  for (std::uint32_t index = 1; index < tree.slot_count(); ++index) {
    const tree::Node* node = tree.node(index);

    if (node == nullptr) {
      free_.push_back(tree.id_of(index));
    } else {
      entries_.push_back({.id = tree.id_of(index), .kind = kind_of(*node)});
    }
  }

  fresh_ = std::max(tree.slot_count(), 2U);
  next_seq_ = tree.frame_seq() + 1 + rng.below(3);
}

Segment& Generator::current() { return batch_->at(batch_->size() - 1); }

void Generator::put(Opcode opcode, std::initializer_list<std::uint32_t> args) {
  Segment& segment = current();

  segment.ops.push_back(tree::op_header(opcode, static_cast<std::uint32_t>(args.size() + 1)));
  segment.ops.insert(segment.ops.end(), args.begin(), args.end());
}

void Generator::maybe_split(std::uint32_t percent) {
  if (batch_->size() < 4 && !current().ops.empty() && rng_->percent(percent)) batch_->open();
}

void Generator::finish(std::uint32_t commit_percent) {
  if (rng_->percent(commit_percent)) op_commit();
}

// The model

tree::NodeId Generator::any_id() {
  return nth(entries_, rng_->below(static_cast<std::uint32_t>(entries_.size()))).id;
}

tree::NodeId Generator::wrong_id() {
  switch (rng_->below(6)) {
    case 0:
      return 0;
    case 1:
      return tree::kRootId;
    case 2:
      return any_id() + (1U << tree::kIndexBits);
    case 3:
      return tree::make_id(tree_->slot_count() + rng_->below(8), 0);
    case 4:
      return rng_->word();
    default:
      return tree::make_id(tree::kMaxNodes + rng_->below(3), 0);
  }
}

tree::NodeId Generator::pick_id() { return rng_->percent(bad_percent_) ? wrong_id() : any_id(); }

tree::NodeId Generator::pick_kind(Kind kind) {
  const std::size_t count = entries_.size();
  const std::size_t start = rng_->below(static_cast<std::uint32_t>(count));

  for (std::size_t step = 0; step < count; ++step) {
    const Entry& entry = nth(entries_, (start + step) % count);

    if (entry.kind == kind) return entry.id;
  }

  return any_id();
}

Entry Generator::movable_entry() {
  if (rng_->percent(bad_percent_)) return {.id = wrong_id(), .kind = Kind::kView};

  if (entries_.size() < 2) return nth(entries_, 0);

  return nth(entries_, 1 + rng_->below(static_cast<std::uint32_t>(entries_.size() - 1)));
}

tree::NodeId Generator::new_id() {
  if (rng_->percent(bad_percent_)) return pick_id();

  if (!free_.empty() && rng_->percent(97)) {
    const std::size_t at = rng_->below(static_cast<std::uint32_t>(free_.size()));
    const tree::NodeId id = nth(free_, at);

    nth(free_, at) = free_.back();
    free_.pop_back();

    return id;
  }

  return tree::make_id(fresh_++, 0);
}

tree::NodeId Generator::pick_parent(Kind child) {
  // A text_input as parent is the other refused insert.
  if (rng_->percent(bad_percent_))
    return rng_->percent(25) ? pick_kind(Kind::kTextInput) : wrong_id();

  return pick_kind(child == Kind::kTextNode ? Kind::kTextElement : Kind::kView);
}

tree::NodeId Generator::pick_before(tree::NodeId parent, tree::NodeId child) {
  if (rng_->percent(bad_percent_)) return pick_id();

  if (rng_->percent(70)) return 0;
  const tree::Node* node = tree_->node(tree::id_index(parent));

  if (node == nullptr || node->children.empty()) return 0;

  const std::uint32_t slot =
      nth(node->children, rng_->below(static_cast<std::uint32_t>(node->children.size())));

  const tree::NodeId anchor = tree_->id_of(slot);

  return anchor == child ? 0 : anchor;
}

void Generator::add(tree::NodeId id, Kind kind) { entries_.push_back({.id = id, .kind = kind}); }

void Generator::forget(tree::NodeId id) {
  for (std::size_t at = 1; at < entries_.size(); ++at) {
    if (nth(entries_, at).id != id) continue;
    nth(entries_, at) = entries_.back();
    entries_.pop_back();

    return;
  }
}

std::uint32_t Generator::seq() {
  if (rng_->percent(bad_percent_)) return rng_->below(tree_->frame_seq() + 1);
  const std::uint32_t value = next_seq_;

  next_seq_ += 1 + rng_->below(3);

  return value;
}

// Values

std::uint32_t Generator::interesting() {
  const std::uint32_t pick = rng_->below(10);

  if (pick < 3) return nth(kSpecial, rng_->below(static_cast<std::uint32_t>(kSpecial.size())));

  if (pick < 5) return rng_->below(64);

  if (pick < 8) return any_id();

  return rng_->word();
}

std::uint32_t Generator::bad_float() {
  constexpr std::array<float, 5> kBad = {
      std::numeric_limits<float>::quiet_NaN(),
      std::numeric_limits<float>::infinity(),
      -std::numeric_limits<float>::infinity(),
      -1.0F,
      2.0E30F,
  };

  return std::bit_cast<std::uint32_t>(
      nth(kBad, rng_->below(static_cast<std::uint32_t>(kBad.size()))));
}

std::uint32_t Generator::f32_bits(const tree::PropInfo& info) {
  if (rng_->percent(bad_percent_)) return bad_float();
  float value = static_cast<float>(rng_->below(2000)) / 8.0F;

  if (rng_->percent(3)) value *= 1.0E6F;

  if (info.min < 0 && rng_->percent(30)) value = -value;

  return std::bit_cast<std::uint32_t>(std::clamp(value, info.min, info.max));
}

std::uint32_t Generator::enum_value(const tree::PropInfo& info) {
  const auto names = static_cast<std::uint32_t>(info.names.size());

  if (rng_->percent(bad_percent_)) return names + rng_->below(3);

  return rng_->below(names);
}

std::uint32_t Generator::any_bits(const tree::PropInfo& info) {
  switch (info.kind) {
    case tree::PropKind::kF32:
      return f32_bits(info);
    case tree::PropKind::kEnum:
      return enum_value(info);
    case tree::PropKind::kU32:
      // A random word is nearly always past a flag's maximum, and would reject most batches.
      if (info.max <= 1.0F && !rng_->percent(bad_percent_)) return rng_->below(2);

      return rng_->word();
    default:
      return rng_->word();
  }
}

std::uint32_t Generator::prop_word(const tree::PropInfo& info) {
  if (!rng_->percent(bad_percent_ / 2)) return static_cast<std::uint32_t>(info.id);

  return rng_->percent(50) ? rng_->below(3) * 100 : rng_->below(300);
}

const tree::PropInfo& Generator::pick_prop(const std::vector<const tree::PropInfo*>& list) {
  if (rng_->percent(bad_percent_)) {
    return nth(tree::kPropInfos, rng_->below(static_cast<std::uint32_t>(tree::kPropInfos.size())));
  }

  return *nth(list, rng_->below(static_cast<std::uint32_t>(list.size())));
}

void Generator::append_text(Segment& segment) {
  if (rng_->percent(2)) {
    const std::uint32_t length = rng_->between(300, 600);

    for (std::uint32_t at = 0; at < length; ++at) segment.strings.push_back('a' + (at % 7));

    return;
  }

  const std::uint32_t pieces = rng_->below(7);

  for (std::uint32_t piece = 0; piece < pieces; ++piece) {
    for (const char letter :
         nth(kPieces, rng_->below(static_cast<std::uint32_t>(kPieces.size())))) {
      segment.strings.push_back(static_cast<std::uint8_t>(letter));
    }
  }
}

std::pair<std::uint32_t, std::uint32_t> Generator::bad_text(Segment& segment,
                                                            std::uint32_t offset) {
  switch (rng_->below(3)) {
    case 0:
      return {offset + 1000, 4};
    case 1:
      return {0, tree::kMaxStringBytes + 1};
    default:
      for (const char letter :
           nth(kBadUtf8, rng_->below(static_cast<std::uint32_t>(kBadUtf8.size())))) {
        segment.strings.push_back(static_cast<std::uint8_t>(letter));
      }

      return {offset, static_cast<std::uint32_t>(segment.strings.size()) - offset};
  }
}

std::pair<std::uint32_t, std::uint32_t> Generator::text() {
  Segment& segment = current();
  const auto offset = static_cast<std::uint32_t>(segment.strings.size());

  if (rng_->percent(bad_percent_)) return bad_text(segment, offset);
  append_text(segment);

  return {offset, static_cast<std::uint32_t>(segment.strings.size()) - offset};
}

// One op each

void Generator::op_create() {
  const tree::NodeId id = new_id();
  const Kind kind = element_kind(*rng_);
  std::uint32_t type = element_type(kind);

  if (rng_->percent(bad_percent_)) type = rng_->below(5);

  put(Opcode::kCreate, {id, type});
  add(id, kind);
}

void Generator::op_create_text() {
  const tree::NodeId id = new_id();
  const auto [offset, length] = text();

  put(Opcode::kCreateText, {id, offset, length});
  add(id, Kind::kTextNode);
}

void Generator::op_destroy() {
  const Entry victim = movable_entry();

  put(Opcode::kDestroy, {victim.id});
  forget(victim.id);
}

void Generator::op_insert() {
  const Entry child = movable_entry();
  tree::NodeId parent = pick_parent(child.kind);

  for (int attempt = 0;
       attempt < 3 && tree_->contains(tree::id_index(child.id), tree::id_index(parent));
       ++attempt) {
    parent = pick_parent(child.kind);
  }

  const tree::NodeId before = pick_before(parent, child.id);

  put(Opcode::kInsert, {parent, child.id, before});
}

void Generator::op_remove() {
  const Entry child = movable_entry();
  const tree::Node* node = tree_->node(tree::id_index(child.id));
  const std::uint32_t parent_slot = node != nullptr ? node->parent : 0;
  const tree::NodeId parent = parent_slot != 0 ? tree_->id_of(parent_slot) : tree::kRootId;

  put(Opcode::kRemove, {rng_->percent(bad_percent_) ? pick_id() : parent, child.id});
}

void Generator::op_set_f32() {
  const tree::PropInfo& info = pick_prop(nth(by_kind_, kF32));

  put(Opcode::kSetF32, {pick_id(), prop_word(info), f32_bits(info)});
}

void Generator::op_set_u32() {
  const tree::PropInfo& info = pick_prop(u32_props_);

  put(Opcode::kSetU32, {pick_id(), prop_word(info), any_bits(info)});
}

void Generator::op_set_color() {
  const tree::PropInfo& info = pick_prop(nth(by_kind_, kColor));

  put(Opcode::kSetColor, {pick_id(), prop_word(info), rng_->word()});
}

void Generator::op_set_str() {
  const tree::PropInfo& info = pick_prop(nth(by_kind_, kStr));
  const tree::NodeId id = pick_id();
  const auto [offset, length] = text();

  put(Opcode::kSetStr, {id, prop_word(info), offset, length});
}

void Generator::op_style_block() {
  const std::uint32_t pairs = rng_->between(1, 5);
  const tree::NodeId id = pick_id();
  const std::uint32_t claimed = rng_->percent(bad_percent_) ? pairs + 1 : pairs;
  Segment& segment = current();

  segment.ops.push_back(tree::op_header(Opcode::kSetStyleBlock, 3 + (pairs * 2)));
  segment.ops.push_back(id);
  segment.ops.push_back(claimed);

  for (std::uint32_t pair = 0; pair < pairs; ++pair) {
    const std::uint32_t pick = rng_->below(3);
    const std::array<std::size_t, 3> kinds = {kF32, kEnum, kColor};
    const std::size_t kind = nth(kinds, pick);
    const tree::PropInfo& info = pick_prop(nth(by_kind_, kind));

    segment.ops.push_back(prop_word(info));
    segment.ops.push_back(any_bits(info));
  }
}

void Generator::op_unset() {
  const tree::PropInfo& info =
      nth(tree::kPropInfos, rng_->below(static_cast<std::uint32_t>(tree::kPropInfos.size())));

  put(Opcode::kUnset, {pick_id(), prop_word(info)});
}

void Generator::op_set_text() {
  const tree::NodeId id = rng_->percent(bad_percent_) ? pick_id() : pick_kind(Kind::kTextNode);
  const auto [offset, length] = text();

  put(Opcode::kSetText, {id, offset, length});
}

void Generator::op_listen() {
  constexpr std::uint32_t kUnknownBit = tree::kEventMaskAll + 1U;

  const std::uint32_t mask =
      rng_->percent(bad_percent_) ? rng_->word() | kUnknownBit : rng_->below(kUnknownBit);

  put(Opcode::kListen, {pick_id(), mask});
}

void Generator::op_bind_live() {
  const tree::PropInfo& info = pick_prop(live_props_);
  const bool bad = rng_->percent(bad_percent_);
  const std::uint32_t slot = bad ? tree::kMaxLiveSlots + rng_->below(4) : rng_->below(64);
  const float scale = static_cast<float>(rng_->below(64)) / 8.0F;
  const float offset = (static_cast<float>(rng_->below(800)) / 8.0F) - 50.0F;

  put(Opcode::kBindLive,
      {
          pick_id(),
          prop_word(info),
          slot,
          bad && rng_->percent(50) ? bad_float() : std::bit_cast<std::uint32_t>(scale),
          std::bit_cast<std::uint32_t>(offset),
      });
}

void Generator::op_animate() {
  const tree::PropInfo& info = pick_prop(nth(by_kind_, rng_->percent(50) ? kF32 : kColor));
  const tree::NodeId id = pick_id();
  const std::uint32_t target = any_bits(info);

  put(Opcode::kAnimate, {id, prop_word(info), target, rng_->word()});
}

void Generator::op_command() {
  const tree::CommandInfo& info =
      nth(tree::kCommandInfos, rng_->below(static_cast<std::uint32_t>(tree::kCommandInfos.size())));

  const bool bad = rng_->percent(bad_percent_);
  const std::uint32_t command = bad ? rng_->below(7) : static_cast<std::uint32_t>(info.command);
  const std::uint32_t args = info.arg_words + (bad && rng_->percent(50) ? 1U : 0U);
  const tree::NodeId id = pick_id();
  Segment& segment = current();

  segment.ops.push_back(tree::op_header(Opcode::kCommand, 3 + args));
  segment.ops.push_back(id);
  segment.ops.push_back(command);

  for (std::uint32_t arg = 0; arg < args; ++arg) segment.ops.push_back(rng_->word());
}

void Generator::op_commit() { put(Opcode::kCommit, {seq()}); }

// Steps of a model writer

void Generator::grow_text(tree::NodeId element) {
  const tree::NodeId id = new_id();
  const auto [offset, length] = text();

  put(Opcode::kCreateText, {id, offset, length});
  add(id, Kind::kTextNode);
  put(Opcode::kInsert, {element, id, 0});
}

void Generator::grow() {
  if (entries_.size() >= kSoftCap) {
    op_destroy();

    return;
  }

  const tree::NodeId id = new_id();
  const Kind kind = element_kind(*rng_);

  put(Opcode::kCreate, {id, element_type(kind)});
  add(id, kind);
  put(Opcode::kInsert, {pick_parent(Kind::kView), id, 0});

  if (kind == Kind::kTextElement) grow_text(id);
}

void Generator::step() {
  static constexpr std::array<Step, 16> kSteps = {
      {
          {.weight = 16, .run = &Generator::grow},
          {.weight = 16, .run = &Generator::op_set_f32},
          {.weight = 8, .run = &Generator::op_set_u32},
          {.weight = 8, .run = &Generator::op_set_color},
          {.weight = 2, .run = &Generator::op_set_str},
          {.weight = 6, .run = &Generator::op_style_block},
          {.weight = 5, .run = &Generator::op_unset},
          {.weight = 6, .run = &Generator::op_set_text},
          {.weight = 3, .run = &Generator::op_listen},
          {.weight = 4, .run = &Generator::op_bind_live},
          {.weight = 3, .run = &Generator::op_animate},
          {.weight = 3, .run = &Generator::op_command},
          {.weight = 7, .run = &Generator::op_insert},
          {.weight = 3, .run = &Generator::op_remove},
          {.weight = 4, .run = &Generator::op_destroy},
          {.weight = 1, .run = &Generator::op_commit},
      },
  };

  if (entries_.size() < 4) {
    grow();

    return;
  }

  std::uint32_t pick = rng_->below(95);

  for (const Step& candidate : kSteps) {
    if (pick < candidate.weight) {
      (this->*candidate.run)();

      return;
    }

    pick -= candidate.weight;
  }
}

void Generator::framed(Rng& rng, Batch& batch, const tree::Tree& tree) {
  static constexpr std::array<Emit, 17> kOps = {
      &Generator::op_create,   &Generator::op_create,      &Generator::op_create_text,
      &Generator::op_destroy,  &Generator::op_insert,      &Generator::op_remove,
      &Generator::op_set_f32,  &Generator::op_set_u32,     &Generator::op_set_color,
      &Generator::op_set_str,  &Generator::op_style_block, &Generator::op_unset,
      &Generator::op_set_text, &Generator::op_listen,      &Generator::op_bind_live,
      &Generator::op_animate,  &Generator::op_command,
  };

  begin(rng, batch, tree, 1 + rng.below(6));
  const std::uint32_t count = rng.between(1, 12);

  for (std::uint32_t op = 0; op < count; ++op) {
    (this->*nth(kOps, rng.below(static_cast<std::uint32_t>(kOps.size()))))();
    maybe_split(10);
  }

  finish(85);
}

void Generator::modeled(Rng& rng, Batch& batch, const tree::Tree& tree) {
  begin(rng, batch, tree, 0);
  const std::uint32_t count = rng.between(1, 24);

  for (std::uint32_t op = 0; op < count; ++op) {
    step();
    maybe_split(4);
  }

  finish(92);

  if (rng.percent(40)) mutate();
}

}  // namespace scx::fuzz
