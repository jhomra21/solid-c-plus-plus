#include "scx/tree/op_writer.h"

#include <algorithm>
#include <bit>
#include <cstring>
#include <vector>

#include "scx/core/nth.h"

namespace scx::tree {

namespace {

std::uint32_t word_of(float value) { return std::bit_cast<std::uint32_t>(value); }

std::uint32_t word_of(PropId prop) { return static_cast<std::uint32_t>(prop); }

}  // namespace

OpWriter::OpWriter(OpBuffer* buffer, ChunkSink* chunk_target)
    : buffer_(buffer), chunk_target_(chunk_target), frame_seq_(buffer->frame_seq()) {}

NodeId OpWriter::allocate_id() {
  const NodeId id = ids_.allocate();

  if (id == 0 && error_ == WriteError::kNone) error_ = WriteError::kOutOfIds;

  return id;
}

bool OpWriter::fits(std::size_t words, std::size_t string_bytes) const {
  return buffer_->write_cursor() + words <= buffer_->words().size() &&
         buffer_->string_cursor() + string_bytes <= buffer_->strings().size();
}

bool OpWriter::reserve(std::size_t words, std::size_t string_bytes) {
  if (fits(words, string_bytes)) return true;

  const bool has_ops = buffer_->write_cursor() > kHeaderWords;

  if (chunk_target_ == nullptr || !has_ops) {
    error_ = WriteError::kOverflow;

    return false;
  }

  if (!chunk_target_->flush_chunk(*buffer_)) {
    error_ = WriteError::kChunkRejected;

    return false;
  }

  if (fits(words, string_bytes)) return true;
  error_ = WriteError::kOverflow;

  return false;
}

void OpWriter::write_op(Opcode opcode, std::span<const std::uint32_t> args,
                        std::optional<std::string_view> text) {
  if (error_ != WriteError::kNone) return;
  const std::size_t text_bytes = text ? text->size() : 0;
  const std::size_t words = 1 + args.size() + (text ? 2 : 0);

  if (!reserve(words, text_bytes)) return;
  const std::uint32_t string_offset = buffer_->string_cursor();

  if (text) {
    if (text_bytes > 0) {
      std::memcpy(buffer_->strings().data() + string_offset, text->data(), text_bytes);
    }

    buffer_->set_string_cursor(string_offset + static_cast<std::uint32_t>(text_bytes));
  }

  const std::span<std::uint32_t> out = buffer_->words();
  std::uint32_t cursor = buffer_->write_cursor();

  nth(out, cursor++) = op_header(opcode, static_cast<std::uint32_t>(words));

  for (const std::uint32_t arg : args) nth(out, cursor++) = arg;

  if (text) {
    nth(out, cursor++) = string_offset;
    nth(out, cursor++) = static_cast<std::uint32_t>(text_bytes);
  }

  buffer_->set_write_cursor(cursor);
}

void OpWriter::write_fixed(Opcode opcode, std::initializer_list<std::uint32_t> args) {
  write_op(opcode, std::span<const std::uint32_t>(args.begin(), args.size()), std::nullopt);
}

void OpWriter::create(NodeId id, ElementType type) {
  write_fixed(Opcode::kCreate, {id, static_cast<std::uint32_t>(type)});
}

void OpWriter::create_text(NodeId id, std::string_view text) {
  const std::array<std::uint32_t, 1> args{id};

  write_op(Opcode::kCreateText, args, text);
}

void OpWriter::destroy(NodeId id) { write_fixed(Opcode::kDestroy, {id}); }

void OpWriter::insert(NodeId parent, NodeId child, NodeId before) {
  write_fixed(Opcode::kInsert, {parent, child, before});
}

void OpWriter::remove(NodeId parent, NodeId child) {
  write_fixed(Opcode::kRemove, {parent, child});
}

void OpWriter::set_f32(NodeId id, PropId prop, float value) {
  write_fixed(Opcode::kSetF32, {id, word_of(prop), word_of(value)});
}

void OpWriter::set_u32(NodeId id, PropId prop, std::uint32_t value) {
  write_fixed(Opcode::kSetU32, {id, word_of(prop), value});
}

void OpWriter::set_color(NodeId id, PropId prop, std::uint32_t rgba) {
  write_fixed(Opcode::kSetColor, {id, word_of(prop), rgba});
}

void OpWriter::set_str(NodeId id, PropId prop, std::string_view value) {
  const std::array<std::uint32_t, 2> args{id, word_of(prop)};

  write_op(Opcode::kSetStr, args, value);
}

void OpWriter::set_style_block(NodeId id, std::span<const StyleEntry> entries) {
  std::vector<std::uint32_t> args;

  args.reserve(2 + (entries.size() * 2));
  args.push_back(id);
  args.push_back(static_cast<std::uint32_t>(entries.size()));

  for (const StyleEntry& entry : entries) {
    args.push_back(word_of(entry.prop));
    args.push_back(entry.bits);
  }

  write_op(Opcode::kSetStyleBlock, args, std::nullopt);
}

void OpWriter::unset(NodeId id, PropId prop) { write_fixed(Opcode::kUnset, {id, word_of(prop)}); }

void OpWriter::set_text(NodeId id, std::string_view text) {
  const std::array<std::uint32_t, 1> args{id};

  write_op(Opcode::kSetText, args, text);
}

void OpWriter::listen(NodeId id, std::uint32_t event_mask) {
  write_fixed(Opcode::kListen, {id, event_mask});
}

void OpWriter::bind_live(NodeId id, PropId prop, std::uint32_t slot, float scale, float offset) {
  write_fixed(Opcode::kBindLive, {id, word_of(prop), slot, word_of(scale), word_of(offset)});
}

void OpWriter::animate(NodeId id, PropId prop, float target, std::uint32_t motion_token) {
  write_fixed(Opcode::kAnimate, {id, word_of(prop), word_of(target), motion_token});
}

void OpWriter::command(NodeId id, Command command, std::span<const std::uint32_t> args) {
  std::vector<std::uint32_t> words;

  words.reserve(2 + args.size());
  words.push_back(id);
  words.push_back(static_cast<std::uint32_t>(command));
  words.insert(words.end(), args.begin(), args.end());
  write_op(Opcode::kCommand, words, std::nullopt);
}

std::uint32_t OpWriter::commit() {
  const std::uint32_t seq = frame_seq_ + 1;

  write_fixed(Opcode::kCommit, {seq});

  if (error_ != WriteError::kNone) return 0;
  frame_seq_ = seq;
  buffer_->set_frame_seq(seq);

  return seq;
}

}  // namespace scx::tree
