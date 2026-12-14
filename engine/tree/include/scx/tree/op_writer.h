#pragma once

#include <array>
#include <cstdint>
#include <initializer_list>
#include <optional>
#include <span>
#include <string_view>

#include "scx/tree/node_id.h"
#include "scx/tree/op_buffer.h"
#include "scx/tree/schema.h"

namespace scx::tree {

/** What a writer calls when its buffer is full: the engine takes the ops written so far. */
class ChunkSink {
 public:
  ChunkSink() = default;
  ChunkSink(const ChunkSink&) = delete;
  ChunkSink& operator=(const ChunkSink&) = delete;
  ChunkSink(ChunkSink&&) = delete;
  ChunkSink& operator=(ChunkSink&&) = delete;
  virtual ~ChunkSink() = default;

  /** Copies the buffer into a pending batch and empties it. False when the engine refused it. */
  virtual bool flush_chunk(OpBuffer& buffer) = 0;
};

/** One property of a SET_STYLE_BLOCK: the value is the raw word (f32 bits, enum value or color). */
struct StyleEntry {
  PropId prop = PropId::kWidth;
  std::uint32_t bits = 0;
};

enum class WriteError : std::uint8_t {
  kNone,
  /** An op or its string does not fit, even in an empty buffer, or there is no chunk target. */
  kOverflow,
  /** The engine refused a chunk the writer flushed. */
  kChunkRejected,
  /** All ids are in use. */
  kOutOfIds,
};

/**
 * Writes ops into an OpBuffer. The C++ builder uses it now; the TS writer in M3 mirrors it word for
 * word, which is why it does no validation beyond what fits: the decoder is the one judge.
 *
 * Errors are sticky, like a stream's failbit: the first failure is kept, later writes do nothing,
 * and ok() says whether every write so far went in. No op is ever half written.
 *
 * With a chunk target the writer calls flush_chunk when the buffer is full and writes on, which is
 * the only call into the engine a writer makes (plan section 2).
 */
class OpWriter {
 public:
  OpWriter(OpBuffer* buffer, ChunkSink* chunk_target);

  NodeId allocate_id();
  void release_id(NodeId id) { ids_.release(id); }
  /** For an id allocated but never created: the batch holding its CREATE was refused. */
  void give_back_id(NodeId id) { ids_.give_back(id); }

  void create(NodeId id, ElementType type);
  void create_text(NodeId id, std::string_view text);
  void destroy(NodeId id);
  void insert(NodeId parent, NodeId child, NodeId before = 0);
  void remove(NodeId parent, NodeId child);
  void set_f32(NodeId id, PropId prop, float value);
  void set_u32(NodeId id, PropId prop, std::uint32_t value);
  void set_color(NodeId id, PropId prop, std::uint32_t rgba);
  void set_str(NodeId id, PropId prop, std::string_view value);
  void set_style_block(NodeId id, std::span<const StyleEntry> entries);
  void unset(NodeId id, PropId prop);
  void set_text(NodeId id, std::string_view text);
  void listen(NodeId id, std::uint32_t event_mask);
  void bind_live(NodeId id, PropId prop, std::uint32_t slot, float scale, float offset);
  void animate(NodeId id, PropId prop, float target, std::uint32_t motion_token);
  void command(NodeId id, Command command, std::span<const std::uint32_t> args = {});

  /** Ends the batch with the next frame number. Returns that number. */
  std::uint32_t commit();

  bool ok() const { return error_ == WriteError::kNone; }
  WriteError error() const { return error_; }
  /** Forgets a failure, after the caller dropped the half-written batch. */
  void clear_error() { error_ = WriteError::kNone; }

 private:
  void write_op(Opcode opcode, std::span<const std::uint32_t> args,
                std::optional<std::string_view> text);
  void write_fixed(Opcode opcode, std::initializer_list<std::uint32_t> args);
  bool reserve(std::size_t words, std::size_t string_bytes);
  bool fits(std::size_t words, std::size_t string_bytes) const;

  OpBuffer* buffer_;
  ChunkSink* chunk_target_;
  IdAllocator ids_;
  std::uint32_t frame_seq_ = 0;
  WriteError error_ = WriteError::kNone;
};

}  // namespace scx::tree
