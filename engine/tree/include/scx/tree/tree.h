#pragma once

#include <array>
#include <bitset>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/core/nth.h"
#include "scx/text/text_ref.h"
#include "scx/tree/node_id.h"
#include "scx/tree/schema.h"

namespace scx::tree {

/**
 * Props with an id below this have a fixed word in every element. The others are the ones from
 * Phase 3 on, which few elements set: a word each would grow every node of a tree of tens of
 * thousands, so they share one vector with the strings and cost a node nothing unless set.
 */
inline constexpr std::size_t kInlineProps = 64;

/** The props one element has set. Unset props read as the schema default. */
class PropStore {
 public:
  bool has(PropId prop) const {
    return index(prop) < kInlineProps ? set_.test(index(prop)) : find(prop) != nullptr;
  }
  std::uint32_t bits(PropId prop) const {
    if (index(prop) < kInlineProps) return nth(bits_, index(prop));
    const Extra* extra = find(prop);

    return extra == nullptr ? 0 : extra->bits;
  }
  float f32(PropId prop) const;
  std::uint32_t u32(PropId prop) const;
  /** The string, or nullptr when the prop is not set. */
  const std::string* str(PropId prop) const;

  void set_bits(PropId prop, std::uint32_t bits);
  void set_str(PropId prop, std::string value);
  void unset(PropId prop);

  bool empty() const { return set_.none() && extras_.empty(); }

 private:
  /** A string of any id, or the word of a prop from kInlineProps up. */
  struct Extra {
    PropId prop;
    std::uint32_t bits = 0;
    std::string text;
  };

  static std::size_t index(PropId prop) { return static_cast<std::size_t>(prop); }
  const Extra* find(PropId prop) const;

  std::array<std::uint32_t, kInlineProps> bits_{};
  std::bitset<kInlineProps> set_;
  std::vector<Extra> extras_;
};

/** A BIND_LIVE binding: paint replaces the prop's value with slot * scale + offset. */
struct LiveBinding {
  PropId prop = PropId::kWidth;
  std::uint32_t slot = 0;
  float scale = 1;
  float offset = 0;
};

/** One child as its parent's bounds keep it, so a long list is tested without touching each child's
 * node. */
struct KidReach {
  std::uint32_t index = 0;
  /** The child's subtree reach in the parent's space (child rect and static translate applied). */
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
  /** What skipping it would skip: the nodes paint walks in it, and those with a drawing of their
   * own. */
  std::uint32_t nodes = 0;
  std::uint32_t drawing = 0;
  /** The child, or something below it, has a live translate: it is always walked. */
  bool walk = false;
  /** Nothing in the child's counted part draws. */
  bool empty = true;
};

/**
 * Where a node's own drawing and all its descendants' can reach, in device pixels at one scale,
 * measured from the node's own box origin and before the node's own transform (translate and
 * scale, which paint applies, live or static, when it tests). A child's reach is mapped into the
 * parent through the child's static transform. A node with `clip` cuts what is under it at its own
 * box. A child with a transform bound to a live slot, or a scale of 0, is left out and walked, and
 * live_below says some descendant outside a clip is such a child. Paint makes it lazily and the
 * tree clears it, along the path to the root, whenever a change could alter it.
 */
struct SubtreeBounds {
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
  /** The device scale it was made at. Zero means it has to be made again. */
  float scale = 0;
  /** Elements in the subtree that paint walks, the node included, without live-translated ones. */
  std::uint32_t nodes = 0;
  /** Of those, the ones with a fill or a text of their own. */
  std::uint32_t drawing = 0;
  /** Nothing in the counted part of the subtree draws. */
  bool empty = true;
  /** Some descendant is translated by a live slot. */
  bool live_below = false;
  /** The element children, in order. Empty for a text element. */
  std::vector<KidReach> kids;
};

/**
 * What layout found out about a text element's lines, for paint to ask the font engine for the same
 * ones and to cull without asking. In points, as if painted at scale 1.
 */
struct TextLines {
  /** Where the box inside the padding is, and how wide. */
  float left = 0;
  float top = 0;
  float width = 0;
  /** The room the box gives a line, in 1/64 point. */
  std::int32_t room_units = text::kNoWidth;
  /** No line ends because of the room. */
  bool fits = true;
  /** 0 before the first layout. */
  std::uint32_t count = 0;
  /** Of the widest line, and of each. */
  float widest = 0;
  float line_height = 0;
  /** How far ink goes past a line. */
  float over_left = 0;
  float over_up = 0;
  float over_right = 0;
  float over_down = 0;
  bool has_rtl = false;
};

/**
 * What paint found out about a text element at one scale, so that a text which did not change needs
 * one look. All of it follows from the element's props, its `TextLines` and the scale.
 */
struct TextFound {
  /** The scale it is for, of the letters and of the width of the box. 0: nothing is known. */
  float unit = 0;
  float across = 0;
  /** What the ink can cover, in device pixels from the corner of the box inside the padding. */
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
  /** From the top of a line to the first baseline: half of the line's extra height, and the
   * ascent. */
  float half_leading = 0;
  float ascent = 0;
  /** `Line::x` of the first line. */
  float line_x = 0;
  /** `ref` names the layout for this scale, not one from before the last change. */
  bool laid_out = false;
  text::LayoutRef ref;
};

/** What only a text element has, kept apart so the other nodes do not pay for it. */
struct TextPlace {
  // Paint reads this and the start of `lines` for each text it draws.
  TextFound found;
  TextLines lines;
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
   * Of a text element that was laid out, else null. Layout sets `lines`. `found` is a cache that
   * paint fills through a const tree, and the tree resets it with everything it follows from.
   *
   * PERF: shared, because a batch copies each node it touches and a copy of this would be an
   * allocation for each. A batch only resets `found`, so a node that is rolled back loses no more
   * than that.
   */
  std::shared_ptr<TextPlace> text_place;
  /**
   * Whether any translate, scale or origin prop is set or bound to a live slot, and whether clip
   * is on. The tree keeps both current whenever those props or bindings change, so paint and
   * hit-test skip the prop reads for the common node with neither.
   */
  bool transformed = false;
  bool clips = false;
  /** The subtree's reach for culling. A cache paint fills through a const tree. */
  mutable SubtreeBounds bounds;
};

/**
 * What a mutation can have changed in what paint draws for a slot (the damage plan, section 4.1).
 * kSelf: the node's own instances. kSubtree: its instances and all its descendants' (a prop that
 * descendants inherit, a moved rect, an insert or a remove). A mark means "damage the old and the
 * new span of this slot", so it never matters which node holds the slot.
 */
enum class PaintMark : std::uint8_t { kNone, kSelf, kSubtree };

/** Marks past this many become "everything": the full compare is cheaper by then. */
constexpr std::uint32_t kMaxPaintMarks = 1024;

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

  /**
   * The checking mode (Phase 2 M1): empty when the tree is sound, else the first problem found.
   * Links agree both ways (a child's parent is the node that lists it, once), no node is its own
   * ancestor, the live count matches the slots, text nodes and text elements hold only what they
   * may, and every node that layout must rebuild is in the dirty list. It walks every slot and
   * allocates, so only the fuzzer and tests call it.
   */
  std::string check_invariants() const;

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

  /** A rect that differs from the old one also clears the bounds of the node and its ancestors. */
  void set_rect(std::uint32_t index, const Rect& rect);
  void set_text_lines(std::uint32_t index, const TextLines& lines);
  void set_viewport(const Rect& viewport) { viewport_ = viewport; }
  /** Called when layout has rebuilt everything in dirty() and freed(). */
  void clear_dirty();

  /** The slots a mutation marked since the last clear_paint_marks(), each once. */
  std::span<const std::uint32_t> paint_marked() const { return paint_marked_; }
  PaintMark paint_mark(std::uint32_t index) const;
  /** True at the start, after a rollback and past kMaxPaintMarks: compare everything. */
  bool paint_all() const { return paint_all_; }
  /** Whoever paints calls this after it has compared the frame; nothing else does. */
  void clear_paint_marks();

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
    /** Null when the slot was empty. */
    std::unique_ptr<std::optional<Node>> node;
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
  void clear_saved();
  void ensure_slot(std::uint32_t index);
  void mark_dirty(std::uint32_t index);
  /** Clears the cached bounds of a node and of its ancestors, stopping at one already clear. */
  void invalidate_bounds(std::uint32_t index);
  void kill(std::uint32_t index);
  void clear_group(std::uint32_t index, const PropInfo& info);
  /** Recomputes the node's transformed and clips flags from its props and bindings. */
  void refresh_paint_flags(std::uint32_t index);
  void mark_paint(std::uint32_t index, PaintMark mark);
  /** A text node draws nothing itself: a change to it is a change to its text element's glyphs. */
  void mark_text_parent(std::uint32_t index);
  /** A paint prop changed what paint found for a text. */
  void forget_found(std::uint32_t index, PropId prop);

  std::vector<Slot> slots_;
  std::vector<Saved> saved_;
  /**
   * Empty: the memory of the copies of the last batches, for those of the next. The next batch
   * mostly touches as many nodes, and a heap that is given thousands of copies back after every
   * batch gives their pages back to the system and has to fetch them again. When batches get
   * smaller, half goes with each.
   */
  std::vector<std::unique_ptr<std::optional<Node>>> spare_;
  std::uint32_t epoch_ = 0;
  BatchStart start_;
  bool in_batch_ = false;
  std::uint32_t live_count_ = 0;
  std::uint32_t frame_seq_ = 0;
  std::vector<std::uint32_t> dirty_;
  std::vector<std::uint32_t> freed_;
  bool layout_pending_ = false;
  Rect viewport_;
  // One byte per slot, beside slots_ and not in Node, so a batch never copies or restores them.
  std::vector<std::uint8_t> paint_marks_;
  std::vector<std::uint32_t> paint_marked_;
  bool paint_all_ = true;
};

/** The text of a text element: its text-node children, in order. */
std::string text_content(const Tree& tree, const Node& element);

}  // namespace scx::tree
