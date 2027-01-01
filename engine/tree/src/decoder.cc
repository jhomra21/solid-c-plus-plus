// The op decoder: frames, validates and applies one batch of ops to the tree (plan section 2).
//
// Ways this can fail, written before the code (D-18), with the Reason it reports and the E2E test
// in tools/e2e/ops-replay.test.ts that feeds it through the real scx-ops-replay binary:
//
//  Buffer and framing (checked before any op runs)
//   1. magic or version differ from the schema's        -> bad_magic, bad_version
//   2. writeCursor before the end of the header         -> bad_cursor
//   3. writeCursor or stringCursor past the buffer      -> buffer_overflow (a writer that ran off
//      the end mid-batch leaves exactly this behind)
//   4. an op header with word count 0                   -> zero_word_count
//   5. an op whose word count runs past the cursor      -> truncated_op (a half-written op)
//   6. an opcode the schema does not have               -> unknown_opcode
//   7. a word count that does not fit the opcode        -> bad_word_count (also a STYLE_BLOCK whose
//      count disagrees with its length, and a COMMAND with the wrong number of arguments)
//   8. ops with no COMMIT after them                    -> no_commit: nothing runs, nothing is lost
//   9. a COMMIT inside a flushed chunk                  -> commit_in_chunk
//  10. a COMMIT whose frameSeq is not above the last    -> frame_seq_backwards
//
//  Ids
//  11. id 0, or a slot index of 0 or past kMaxNodes     -> invalid_id
//  12. an id nothing was created for                    -> unknown_id
//  13. an id with an old generation, or a destroyed id  -> stale_id (also CREATE with the wrong
//      generation for its slot)
//  14. CREATE with an id that is alive                  -> id_in_use
//
//  Structure
//  15. INSERT that would make a node its own ancestor   -> cycle
//  16. INSERT onto a text element of anything but text nodes, or a text node into a view
//      -> text_parent
//  17. INSERT or REMOVE naming a node that is not a child where one is required (beforeId that is
//      not a child of the parent or is the child itself, REMOVE of a non-child) -> not_a_child
//  18. DESTROY, INSERT or REMOVE of the root            -> root_op
//  19. SET_TEXT on an element                           -> not_text_node
//  20. INSERT into a CREATE_TEXT node (a text node has no children) -> text_parent
//  33. INSERT of anything, element or text node, into a text_input -> text_parent
//      (tools/e2e/text-input.test.ts)
//
//  Values
//  21. an unknown prop id                               -> unknown_prop
//  22. an unknown element type                          -> unknown_element_type
//  23. SET_F32 on a color prop, SET_STR on a number...  -> prop_type_mismatch
//  24. NaN or infinity, a number outside the prop's range, an enum value past its last name
//      -> bad_value
//  25. LISTEN with unknown event bits                   -> bad_event_mask
//  26. BIND_LIVE with a slot past kMaxLiveSlots         -> bad_slot
//  27. COMMAND with an unknown command                  -> bad_command
//  28. a string offset or length past the string cursor, or longer than kMaxStringBytes
//      -> string_range
//  29. a string that is not valid UTF-8                 -> bad_utf8
//
//  Atomicity (every item above)
//  30. a bad op after good ones in the same batch       -> the good ones are rolled back: the tree
//      is byte-for-byte the tree it was before, which the tests check with the tree dump.
//  31. BIND_LIVE on a layout prop                       -> prop_type_mismatch (paint reads a live
//      slot, so it can only drive a prop that layout does not read; a bound layout prop would
//      silently stay at its last op value)
//  32. flushed chunks that together hold more than kMaxPendingChunkWords words (their ops, plus
//      their string bytes as words) -> pending_chunk_limit: Document::flush_chunk refuses the
//      chunk, the next apply drops the batch and every pending chunk, so a writer that flushes and
//      never COMMITs cannot grow memory without bound (Phase 2 M1; tools/e2e/ops-replay.test.ts and
//      the flood mode of tools/e2e/fuzz.test.ts)
#include "scx/tree/decoder.h"

#include <array>
#include <bit>
#include <cmath>
#include <expected>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/tree/op_buffer.h"
#include "scx/tree/schema_info.h"

namespace scx::tree {

namespace {

struct Failure {
  Failure() = default;
  Failure(Reason failed, std::string_view explanation) : reason(failed), what(explanation) {}

  Reason reason = Reason::kNone;
  std::string_view what;

  explicit operator bool() const { return reason != Reason::kNone; }
};

constexpr Failure kOk{};

struct OpView {
  Opcode opcode = Opcode::kCommit;
  std::span<const std::uint32_t> args;
  std::span<const std::uint8_t> arena;
};

struct Frame {
  const OpInfo* info = nullptr;
  std::span<const std::uint32_t> args;
  std::size_t words = 0;
};

std::size_t sequence_length(std::uint8_t lead) {
  if (lead < 0x80) return 1;

  if (lead >= 0xC2 && lead <= 0xDF) return 2;

  if (lead >= 0xE0 && lead <= 0xEF) return 3;

  return lead >= 0xF0 && lead <= 0xF4 ? 4 : 0;
}

bool valid_sequence(std::span<const std::uint8_t> sequence) {
  constexpr std::array<std::uint32_t, 5> kMinimum{0, 0, 0x80, 0x800, 0x10000};
  const std::size_t length = sequence.size();
  std::uint32_t code = length == 1 ? nth(sequence, 0) : nth(sequence, 0) & (0xFFU >> (length + 1));

  for (std::size_t index = 1; index < length; ++index) {
    if ((nth(sequence, index) & 0xC0U) != 0x80U) return false;
    code = (code << 6U) | (nth(sequence, index) & 0x3FU);
  }

  const bool surrogate = code >= 0xD800 && code <= 0xDFFF;

  return code >= nth(kMinimum, length) && code <= 0x10FFFF && !surrogate;
}

bool valid_utf8(std::span<const std::uint8_t> bytes) {
  std::size_t at = 0;

  while (at < bytes.size()) {
    const std::size_t length = sequence_length(nth(bytes, at));

    if (length == 0 || at + length > bytes.size()) return false;

    if (!valid_sequence(bytes.subspan(at, length))) return false;
    at += length;
  }

  return true;
}

bool finite_f32(std::uint32_t bits) { return std::isfinite(std::bit_cast<float>(bits)); }

Failure check_bits(const PropInfo& info, std::uint32_t bits) {
  switch (info.kind) {
    case PropKind::kF32: {
      const auto value = std::bit_cast<float>(bits);

      if (!std::isfinite(value)) return {Reason::kBadValue, "the number is not finite"};

      if (value < info.min || value > info.max) {
        return {Reason::kBadValue, "the number is outside the prop's range"};
      }

      return kOk;
    }

    case PropKind::kEnum:
      if (bits >= info.names.size()) return {Reason::kBadValue, "the enum value has no name"};

      return kOk;

    case PropKind::kStr:
      return {Reason::kPropTypeMismatch, "a string prop needs SET_STR"};

    default:
      return kOk;
  }
}

class Applier {
 public:
  Applier(Tree* tree, ApplyStats* stats) : tree_(tree), stats_(stats) {}

  Failure apply(const OpView& op);

 private:
  using Index = std::expected<std::uint32_t, Failure>;
  using Text = std::expected<std::string, Failure>;

  Index resolve(NodeId id) const;
  Failure check_new(NodeId id) const;
  static Text read_string(const OpView& op, std::size_t at);
  Failure set_scalar(const OpView& op, PropKind kind);

  Failure create(const OpView& op);
  Failure create_text(const OpView& op);
  Failure destroy(const OpView& op);
  Failure insert(const OpView& op);
  Failure check_insert_shape(std::uint32_t parent, std::uint32_t child) const;
  Index resolve_anchor(NodeId anchor, std::uint32_t parent, std::uint32_t child) const;
  Failure remove(const OpView& op);
  Failure set_str(const OpView& op);
  Failure set_style_block(const OpView& op);
  Failure unset(const OpView& op);
  Failure set_text(const OpView& op);
  Failure listen(const OpView& op);
  Failure bind_live(const OpView& op);
  Failure animate(const OpView& op);
  Failure command(const OpView& op);
  Failure commit(const OpView& op);

  Tree* tree_;
  ApplyStats* stats_;
};

Applier::Index Applier::resolve(NodeId id) const {
  const Tree::Resolved found = tree_->resolve(id);

  switch (found.status) {
    case Tree::Lookup::kOk:
      return found.index;
    case Tree::Lookup::kInvalid:
      return std::unexpected(
          Failure{Reason::kInvalidId, "the id is 0 or its slot is out of range"});
    case Tree::Lookup::kStale:
      return std::unexpected(Failure{Reason::kStaleId, "the id's generation is not the slot's"});
    default:
      return std::unexpected(Failure{Reason::kUnknownId, "no node was created with this id"});
  }
}

Failure Applier::check_new(NodeId id) const {
  switch (tree_->check_new(id)) {
    case Tree::NewId::kOk:
      return kOk;
    case Tree::NewId::kInvalid:
      return {Reason::kInvalidId, "the id is 0 or its slot is out of range"};
    case Tree::NewId::kInUse:
      return {Reason::kIdInUse, "a live node already has this id"};
    default:
      return {Reason::kStaleId, "the id's generation is not the one its slot expects"};
  }
}

Applier::Text Applier::read_string(const OpView& op, std::size_t at) {
  const std::uint64_t offset = nth(op.args, at);
  const std::uint64_t length = nth(op.args, at + 1);

  if (length > kMaxStringBytes || offset + length > op.arena.size()) {
    return std::unexpected(Failure{Reason::kStringRange, "the string is outside the arena"});
  }

  const auto bytes = op.arena.subspan(offset, length);

  if (!valid_utf8(bytes))
    return std::unexpected(Failure{Reason::kBadUtf8, "the string is not UTF-8"});

  return std::string(bytes.begin(), bytes.end());
}

Failure Applier::set_scalar(const OpView& op, PropKind kind) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const PropInfo* info = find_prop(nth(op.args, 1));

  if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};
  const bool enum_as_u32 = kind == PropKind::kU32 && info->kind == PropKind::kEnum;

  if (info->kind != kind && !enum_as_u32) {
    return {Reason::kPropTypeMismatch, "the op does not carry this prop's type"};
  }

  if (const Failure bad = check_bits(*info, nth(op.args, 2))) return bad;
  tree_->set_bits(*index, info->id, nth(op.args, 2));

  return kOk;
}

Failure Applier::create(const OpView& op) {
  if (const Failure bad = check_new(nth(op.args, 0))) return bad;

  if (!is_element_type(nth(op.args, 1)))
    return {Reason::kUnknownElementType, "no element type has this value"};
  tree_->create(nth(op.args, 0), static_cast<ElementType>(nth(op.args, 1)));

  return kOk;
}

Failure Applier::create_text(const OpView& op) {
  if (const Failure bad = check_new(nth(op.args, 0))) return bad;
  Text text = read_string(op, 1);

  if (!text) return text.error();
  tree_->create_text(nth(op.args, 0), std::move(*text));

  return kOk;
}

Failure Applier::destroy(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();

  if (*index == Tree::root_index()) return {Reason::kRootOp, "the root cannot be destroyed"};
  tree_->destroy(*index);

  return kOk;
}

Failure Applier::insert(const OpView& op) {
  const Index parent = resolve(nth(op.args, 0));
  const Index child = parent ? resolve(nth(op.args, 1)) : parent;

  if (!parent) return parent.error();

  if (!child) return child.error();

  if (const Failure bad = check_insert_shape(*parent, *child)) return bad;
  const Index before = resolve_anchor(nth(op.args, 2), *parent, *child);

  if (!before) return before.error();
  tree_->insert(*parent, *child, *before);

  return kOk;
}

Failure Applier::check_insert_shape(std::uint32_t parent, std::uint32_t child) const {
  if (child == Tree::root_index()) return {Reason::kRootOp, "the root cannot be a child"};

  const Node& parent_node = *tree_->node(parent);

  if (!parent_node.is_text_node && parent_node.type == ElementType::kTextInput) {
    return {Reason::kTextParent, "a text_input takes no children"};
  }

  if (parent_node.is_text_node ||
      (parent_node.type == ElementType::kText) != tree_->node(child)->is_text_node) {
    return {Reason::kTextParent, "only text nodes go in a text element, and nowhere else"};
  }

  if (tree_->contains(child, parent)) return {Reason::kCycle, "the parent is inside the child"};

  return kOk;
}

/** The slot of beforeId, or 0 when it is 0 (append). */
Applier::Index Applier::resolve_anchor(NodeId anchor, std::uint32_t parent,
                                       std::uint32_t child) const {
  if (anchor == 0) return 0;
  const Index found = resolve(anchor);

  if (!found) return found;

  if (*found == child || tree_->node(*found)->parent != parent) {
    return std::unexpected(
        Failure(Reason::kNotAChild, "beforeId is not another child of the parent"));
  }

  return found;
}

Failure Applier::remove(const OpView& op) {
  const Index parent = resolve(nth(op.args, 0));
  const Index child = parent ? resolve(nth(op.args, 1)) : parent;

  if (!parent) return parent.error();

  if (!child) return child.error();

  if (*child == Tree::root_index()) return {Reason::kRootOp, "the root cannot be removed"};

  if (tree_->node(*child)->parent != *parent) {
    return {Reason::kNotAChild, "the node is not a child of this parent"};
  }

  tree_->remove(*parent, *child);

  return kOk;
}

Failure Applier::set_str(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const PropInfo* info = find_prop(nth(op.args, 1));

  if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};

  if (info->kind != PropKind::kStr)
    return {Reason::kPropTypeMismatch, "SET_STR needs a string prop"};
  Text value = read_string(op, 2);

  if (!value) return value.error();
  tree_->set_str(*index, info->id, std::move(*value));

  return kOk;
}

Failure Applier::set_style_block(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const std::uint64_t count = nth(op.args, 1);

  if (op.args.size() != 2 + (count * 2))
    return {Reason::kBadWordCount, "the count does not match the length"};

  for (std::size_t entry = 0; entry < count; ++entry) {
    const PropInfo* info = find_prop(nth(op.args, 2 + (entry * 2)));

    if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};
    const std::uint32_t bits = nth(op.args, 3 + (entry * 2));

    if (const Failure bad = check_bits(*info, bits)) return bad;
    tree_->set_bits(*index, info->id, bits);
  }

  return kOk;
}

Failure Applier::unset(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const PropInfo* info = find_prop(nth(op.args, 1));

  if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};
  tree_->unset(*index, info->id);

  return kOk;
}

Failure Applier::set_text(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();

  if (!tree_->node(*index)->is_text_node) {
    return {Reason::kNotTextNode, "SET_TEXT needs a node made by CREATE_TEXT"};
  }

  Text text = read_string(op, 1);

  if (!text) return text.error();
  tree_->set_text(*index, std::move(*text));

  return kOk;
}

Failure Applier::listen(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();

  if ((nth(op.args, 1) & ~kEventMaskAll) != 0)
    return {Reason::kBadEventMask, "the mask has unknown event bits"};
  tree_->set_listen(*index, nth(op.args, 1));
  ++stats_->listens;

  return kOk;
}

Failure Applier::bind_live(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const PropInfo* info = find_prop(nth(op.args, 1));

  if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};

  if (info->kind != PropKind::kF32)
    return {Reason::kPropTypeMismatch, "only number props can be bound"};

  if (info->layout) {
    return {Reason::kPropTypeMismatch,
            "only paint props can be bound: layout would have to run on every slot write"};
  }

  if (nth(op.args, 2) >= kMaxLiveSlots)
    return {Reason::kBadSlot, "the slot is past the live slot table"};

  if (!finite_f32(nth(op.args, 3)) || !finite_f32(nth(op.args, 4))) {
    return {Reason::kBadValue, "scale and offset must be finite"};
  }

  tree_->add_binding(*index, {
                                 .prop = info->id,
                                 .slot = nth(op.args, 2),
                                 .scale = std::bit_cast<float>(nth(op.args, 3)),
                                 .offset = std::bit_cast<float>(nth(op.args, 4)),
                             });
  ++stats_->live_bindings;

  return kOk;
}

Failure Applier::animate(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const PropInfo* info = find_prop(nth(op.args, 1));

  if (info == nullptr) return {Reason::kUnknownProp, "no prop has this id"};

  if (info->kind != PropKind::kF32 && info->kind != PropKind::kColor) {
    return {Reason::kPropTypeMismatch, "only number and color props can animate"};
  }

  if (const Failure bad = check_bits(*info, nth(op.args, 2))) return bad;
  ++stats_->animates_ignored;

  return kOk;
}

Failure Applier::command(const OpView& op) {
  const Index index = resolve(nth(op.args, 0));

  if (!index) return index.error();
  const CommandInfo* info = find_command(nth(op.args, 1));

  if (info == nullptr) return {Reason::kBadCommand, "no command has this id"};

  if (op.args.size() != 2 + info->arg_words)
    return {Reason::kBadWordCount, "wrong number of command arguments"};
  ++stats_->commands_ignored;

  return kOk;
}

Failure Applier::commit(const OpView& op) {
  if (nth(op.args, 0) <= tree_->frame_seq()) {
    return {Reason::kFrameSeqBackwards, "the frame number is not above the last one"};
  }

  tree_->set_frame_seq(nth(op.args, 0));
  ++stats_->commits;

  return kOk;
}

Failure Applier::apply(const OpView& op) {
  ++stats_->ops;
  ++nth(stats_->by_opcode, static_cast<std::size_t>(op.opcode));

  switch (op.opcode) {
    case Opcode::kCreate:
      return create(op);
    case Opcode::kCreateText:
      return create_text(op);
    case Opcode::kDestroy:
      return destroy(op);
    case Opcode::kInsert:
      return insert(op);
    case Opcode::kRemove:
      return remove(op);
    case Opcode::kSetF32:
      return set_scalar(op, PropKind::kF32);
    case Opcode::kSetU32:
      return set_scalar(op, PropKind::kU32);
    case Opcode::kSetColor:
      return set_scalar(op, PropKind::kColor);
    case Opcode::kSetStr:
      return set_str(op);
    case Opcode::kSetStyleBlock:
      return set_style_block(op);
    case Opcode::kUnset:
      return unset(op);
    case Opcode::kSetText:
      return set_text(op);
    case Opcode::kListen:
      return listen(op);
    case Opcode::kBindLive:
      return bind_live(op);
    case Opcode::kAnimate:
      return animate(op);
    case Opcode::kCommand:
      return command(op);
    case Opcode::kCommit:
      return commit(op);
    default:
      return {Reason::kUnknownOpcode, "no op has this opcode"};
  }
}

/** The op at \`at\`, whole, or why it is not. */
std::expected<Frame, Failure> read_frame(std::span<const std::uint32_t> ops, std::size_t at) {
  const std::uint32_t header = nth(ops, at);
  const std::uint32_t words = op_header_words(header);

  if (words == 0)
    return std::unexpected(Failure{Reason::kZeroWordCount, "an op has a word count of 0"});

  if (words > ops.size() - at) {
    return std::unexpected(Failure{Reason::kTruncatedOp, "the op runs past the write cursor"});
  }

  const OpInfo* info = find_op(op_header_opcode(header));

  if (info == nullptr)
    return std::unexpected(Failure{Reason::kUnknownOpcode, "no op has this opcode"});
  const bool fits = info->variable ? words >= info->words : words == info->words;

  if (!fits)
    return std::unexpected(
        Failure{Reason::kBadWordCount, "the word count does not fit the opcode"});

  return Frame{.info = info, .args = ops.subspan(at + 1, words - 1), .words = words};
}

/** Frames every op in the span. The end (in words) of the last COMMIT, 0 for none, or a failure. */
std::expected<std::size_t, Rejection> last_commit_end(std::span<const std::uint32_t> ops) {
  std::size_t at = 0;
  std::size_t last = 0;
  std::uint32_t index = 0;

  while (at < ops.size()) {
    const auto frame = read_frame(ops, at);

    if (!frame) {
      return std::unexpected(Rejection{frame.error().reason, "op " + std::to_string(index) + ": " +
                                                                 std::string(frame.error().what)});
    }

    at += frame->words;
    ++index;

    if (frame->info->opcode == Opcode::kCommit) last = at;
  }

  return last;
}

/** Runs the ops of one span in order; the position counts across the whole batch. */
class Runner {
 public:
  Runner(Tree* tree, ApplyResult* result) : applier_(tree, &result->stats), result_(result) {}

  bool run(std::span<const std::uint32_t> ops, std::span<const std::uint8_t> strings) {
    std::size_t at = 0;

    while (at < ops.size()) {
      const auto frame = read_frame(ops, at);

      const Failure bad =
          frame ? applier_.apply(
                      {.opcode = frame->info->opcode, .args = frame->args, .arena = strings})
                : frame.error();

      if (bad) {
        fail(bad, frame ? frame->info->name : std::string_view("?"));

        return false;
      }

      at += frame->words;
      ++result_->op_index;
    }

    return true;
  }

 private:
  void fail(const Failure& failure, std::string_view op_name) {
    result_->status = ApplyStatus::kRejected;
    result_->reason = failure.reason;
    result_->detail = "op " + std::to_string(result_->op_index) + " (" + std::string(op_name) +
                      "): " + std::string(failure.what);
  }

  Applier applier_;
  ApplyResult* result_;
};

}  // namespace

Rejection check_chunk(const Chunk& chunk) {
  std::size_t at = 0;
  std::uint32_t index = 0;

  while (at < chunk.ops.size()) {
    const auto frame = read_frame(chunk.ops, at);

    if (!frame) {
      return {frame.error().reason,
              "chunk op " + std::to_string(index) + ": " + std::string(frame.error().what)};
    }

    if (frame->info->opcode == Opcode::kCommit) {
      return {Reason::kCommitInChunk, "chunk op " + std::to_string(index) + " is a COMMIT"};
    }

    at += frame->words;
    ++index;
  }

  return {};
}

ApplyResult decode_batch(Tree& tree, std::span<const Chunk> chunks,
                         std::span<const std::uint32_t> ops,
                         std::span<const std::uint8_t> strings) {
  ApplyResult result;

  result.frame_seq = tree.frame_seq();
  const auto end = last_commit_end(ops);

  if (!end) {
    result.status = ApplyStatus::kRejected;
    result.reason = end.error().reason;
    result.detail = end.error().detail;

    return result;
  }

  if (*end == 0) {
    result.reason = Reason::kNoCommit;
    result.detail = "no COMMIT yet; the ops wait for one";

    return result;
  }

  tree.begin_batch();
  Runner runner(&tree, &result);
  bool good = true;

  for (const Chunk& chunk : chunks) good = good && runner.run(chunk.ops, chunk.strings);
  good = good && runner.run(ops.first(*end), strings);

  if (!good) {
    tree.rollback_batch();

    return result;
  }

  tree.commit_batch();
  result.status = ApplyStatus::kApplied;
  result.consumed_words = *end;
  result.frame_seq = tree.frame_seq();

  return result;
}

}  // namespace scx::tree
