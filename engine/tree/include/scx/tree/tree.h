#pragma once

#include <array>
#include <bitset>
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/core/nth.h"
#include "scx/text/text_ref.h"
#include "scx/tree/node_id.h"
#include "scx/tree/schema.h"

namespace scx::tree {

/** The props one element has set. Unset props read as the schema default. */
class PropStore {
 public:
  bool has(PropId prop) const { return set_.test(index(prop)); }
  std::uint32_t bits(PropId prop) const { return nth(bits_, index(prop)); }
  float f32(PropId prop) const;
  std::uint32_t u32(PropId prop) const;
  /** The string, or nullptr when the prop is not set. */
  const std::string* str(PropId prop) const;

  void set_bits(PropId prop, std::uint32_t bits);
  void set_str(PropId prop, std::string value);
  void unset(PropId prop);

  bool empty() const { return set_.none(); }

 private:
  static std::size_t index(PropId prop) { return static_cast<std::size_t>(prop); }

  std::array<std::uint32_t, kPropIdLimit> bits_{};
  std::bitset<kPropIdLimit> set_;
  std::vector<std::pair<PropId, std::string>> strings_;
};

/** A BIND_LIVE binding: paint replaces the prop's value with slot * scale + offset. */
struct LiveBinding {
  PropId prop = PropId::kWidth;
  std::uint32_t slot = 0;
  float scale = 1;
  float offset = 0;
};

/** One element, or a text node (made by CREATE_TEXT, only ever a child of a text element).  Links
 * are slot indices, never ids, so they never go stale. */
struct Node {
  bool is_text_node = false;
  ElementType type = ElementType::kView;
  /** Slot index of the parent, 0 when detached or the root. */
  std::uint32_t parent = 0;
  std::vector<std::uint32_t> children;
  PropStore props;
  /** The content of a text node. */
  std::string text;
  std::uint32_t listen_mask = 0;
  std::vector<LiveBinding> bindings;
  /** The layout result relative to the parent's box, in logical points. Set by layout only. */
  Rect rect;
  /** The Yoga node needs to be rebuilt from this node's data. */
  bool layout_dirty = false;
  /**
   * Where the text engine keeps this text element's shaped line. A cache the engine owns, so layout
   * and paint fill it through a const tree. The tree resets it whenever the element's text or a
   * layout prop (font size, weight) changes, which is every change that can alter the line.
   */
  mutable text::TextRef text_ref;
};

/**
 * The engine's retained tree. Painting and the tree dump read it and nothing else (D-23). All
 * changes come from the decoder, one batch at a time: begin_batch, mutations, then commit_batch,
 * or rollback_batch to put every touched node back, which is how a bad op drops its whole batch.
 *
 * Mutators assume the decoder validated their arguments. Slot indices come from `resolve`.
 */
class Tree {
 public:
  enum class Lookup : std::uint8_t { kOk, kInvalid, kStale, kUnknown };

  struct Resolved {
    Lookup status = Lookup::kInvalid;
    std::uint32_t index = 0;
  };

  enum class NewId : std::uint8_t { kOk, kInvalid, kInUse, kStale };

  Tree();

  /** Finds the live node an id names. */
  Resolved resolve(NodeId id) const;

  /** Whether CREATE may use this id. */
  NewId check_new(NodeId id) const;

  /** The live node in a slot, or nullptr. */
  const Node* node(std::uint32_t index) const;
  NodeId id_of(std::uint32_t index) const;
  static std::uint32_t root_index() { return id_index(kRootId); }
  std::uint32_t slot_count() const { return static_cast<std::uint32_t>(slots_.size()); }
  std::uint32_t node_count() const { return live_count_; }
  std::uint32_t frame_seq() const { return frame_seq_; }

  /** True when `ancestor` is `index` or one of its ancestors. */
  bool contains(std::uint32_t ancestor, std::uint32_t index) const;

  /** The logical size layout last ran at. */
  Rect viewport() const { return viewport_; }

  bool layout_pending() const { return layout_pending_; }
  /** Slots whose Yoga node must be rebuilt, and slots that were freed, since the last layout. */
  std::span<const std::uint32_t> dirty() const { return dirty_; }
  std::span<const std::uint32_t> freed() const { return freed_; }

  // Mutations: called by the decoder, and by layout for the last three.
  void begin_batch();
  void commit_batch();
  void rollback_batch();

  void create(NodeId id, ElementType type);
  void create_text(NodeId id, std::string text);
  void destroy(std::uint32_t index);
  void insert(std::uint32_t parent, std::uint32_t child, std::uint32_t before);
  void remove(std::uint32_t parent, std::uint32_t child);
  void set_bits(std::uint32_t index, PropId prop, std::uint32_t bits);
  void set_str(std::uint32_t index, PropId prop, std::string value);
  void unset(std::uint32_t index, PropId prop);
  void set_text(std::uint32_t index, std::string text);
  void set_listen(std::uint32_t index, std::uint32_t mask);
  void add_binding(std::uint32_t index, const LiveBinding& binding);
  void set_frame_seq(std::uint32_t seq) { frame_seq_ = seq; }

  void set_rect(std::uint32_t index, const Rect& rect);
  void set_viewport(const Rect& viewport) { viewport_ = viewport; }
  /** Called when layout has rebuilt everything in dirty() and freed(). */
  void clear_dirty();

 private:
  struct Slot {
    std::unique_ptr<Node> node;
    std::uint8_t generation = 0;
    /** The batch epoch in which this slot was last saved, so each slot is saved once per batch. */
    std::uint32_t saved_epoch = 0;
  };

  /** What a slot held before the open batch first touched it. */
  struct Saved {
    std::uint32_t index = 0;
    std::unique_ptr<Node> node;
    std::uint8_t generation = 0;
  };

  struct BatchStart {
    std::uint32_t live_count = 0;
    std::uint32_t frame_seq = 0;
    std::size_t dirty_size = 0;
    std::size_t freed_size = 0;
    bool layout_pending = false;
  };

  Node& edit(std::uint32_t index);
  void save(std::uint32_t index);
  void ensure_slot(std::uint32_t index);
  void mark_dirty(std::uint32_t index);
  void kill(std::uint32_t index);
  void clear_group(std::uint32_t index, const PropInfo& info);

  std::vector<Slot> slots_;
  std::vector<Saved> saved_;
  std::uint32_t epoch_ = 0;
  BatchStart start_;
  bool in_batch_ = false;
  std::uint32_t live_count_ = 0;
  std::uint32_t frame_seq_ = 0;
  std::vector<std::uint32_t> dirty_;
  std::vector<std::uint32_t> freed_;
  bool layout_pending_ = false;
  Rect viewport_;
};

/** The text of a text element: its text-node children, in order. */
std::string text_content(const Tree& tree, const Node& element);

}  // namespace scx::tree
