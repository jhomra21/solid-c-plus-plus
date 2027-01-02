#pragma once

#include <chrono>
#include <cstddef>
#include <functional>
#include <vector>

#include "scx/text/font_engine.h"
#include "scx/tree/decoder.h"
#include "scx/tree/layout.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/op_buffer.h"
#include "scx/tree/op_writer.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * One retained UI: the op buffer, the writer that fills it, the tree the decoder builds from it and
 * the layout for that tree. Everything that changes the tree goes through apply(), so the C++
 * builder, a JS writer and a replay script all take the same path. The tree is only reachable as
 * const; painting and the tree dump read it and nothing else (D-23).
 *
 * Use it from one thread (D-13, D-23).
 */
class Document final : public ChunkSink {
 public:
  explicit Document(std::size_t op_words = kDefaultOpWords,
                    std::size_t string_bytes = kDefaultStringBytes);

  OpBuffer& buffer() { return buffer_; }
  OpWriter& writer() { return writer_; }
  const Tree& tree() const { return tree_; }
  /** Called by whoever paints, once it has compared the frame (RetainedPaint); nothing else. */
  void clear_paint_marks() { tree_.clear_paint_marks(); }
  /** The live slots BIND_LIVE refers to. The engine's own code writes them; paint reads them. */
  LiveSlots& live_slots() { return live_; }
  const LiveSlots& live_slots() const { return live_; }

  /**
   * Takes the ops written so far as a pending chunk and empties the buffer. They are applied with
   * the next COMMIT. False when the chunk is malformed; the reason is kept and the next apply()
   * rejects the whole batch with it.
   */
  bool flush_chunk(OpBuffer& buffer) override;

  /** Drops the pending chunks of a batch its writer gave up on, so the next COMMIT does not apply
   * them. */
  void discard_chunks();

  /**
   * Words the pending chunks hold: their ops, plus their string bytes counted as words. A chunk
   * that would take it past kMaxPendingChunkWords is refused (pending_chunk_limit).
   */
  std::size_t pending_chunk_words() const { return pending_chunk_words_; }

  /** The reason the last refused chunk gave, or none. Cleared by apply(). */
  const Rejection& chunk_error() const { return chunk_error_; }

  /**
   * Applies the buffer's committed ops (and any pending chunks) as one batch. A rejected batch is
   * dropped completely: the tree is unchanged and the buffer and chunks are emptied. The writer's
   * ids may then disagree with the tree, so a caller treats a rejection as a bug in the writer.
   */
  ApplyResult apply();

  /**
   * The time spent inside apply() so far, every call counted (a rejected or pending one too). The
   * difference between two readings is the apply part of the frames between them, and it is the
   * figure the 10,000-op batch benchmark reads.
   */
  std::chrono::nanoseconds apply_time() const { return apply_time_; }

  /** The writer's COMMIT followed by apply(). A writer that overflowed drops its batch instead. */
  ApplyResult commit();

  /**
   * Called after each applied batch that changed something, on the thread that applied it. The
   * owner of the window invalidates it here, so a tree change always gets a frame. A batch that
   * holds only a COMMIT, or none that ran, does not call it.
   * PERF: std::function is fine here: one indirect call per applied batch, never per op.
   */
  void set_change_listener(std::function<void()> listener) {
    change_listener_ = std::move(listener);
  }

  /** Lays the tree out for a root of this logical size if anything changed. */
  void update_layout(text::FontEngine& font, float width, float height);

  const LayoutStats& layout_stats() const { return layout_.stats(); }

 private:
  /** Empties the buffer and the pending chunks after a rejection, and passes the result on. */
  ApplyResult drop(ApplyResult result);
  ApplyResult apply_batch();
  Rejection check_header() const;

  OpBuffer buffer_;
  OpWriter writer_;
  Tree tree_;
  LiveSlots live_;
  std::chrono::nanoseconds apply_time_{0};
  Layout layout_;
  std::vector<Chunk> chunks_;
  std::size_t pending_chunk_words_ = 0;
  Rejection chunk_error_;
  // PERF: called once per applied batch (see set_change_listener), not per op.
  std::function<void()> change_listener_;
};

}  // namespace scx::tree
