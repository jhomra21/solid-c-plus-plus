#include "scx/tree/tree.h"

#include <algorithm>
#include <array>
#include <bit>

#include "paint_props.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/schema_info.h"

namespace scx::tree {

float PropStore::f32(PropId prop) const {
  return has(prop) ? std::bit_cast<float>(bits(prop)) : prop_info(prop).default_f32;
}

std::uint32_t PropStore::u32(PropId prop) const {
  return has(prop) ? bits(prop) : prop_info(prop).default_u32;
}

const PropStore::Extra* PropStore::find(PropId prop) const {
  const auto found =
      std::ranges::find_if(extras_, [&](const Extra& extra) { return extra.prop == prop; });

  return found == extras_.end() ? nullptr : &*found;
}

const std::string* PropStore::str(PropId prop) const {
  const Extra* extra = find(prop);

  return extra == nullptr || prop_info(prop).kind != PropKind::kStr ? nullptr : &extra->text;
}

void PropStore::set_bits(PropId prop, std::uint32_t bits) {
  if (index(prop) < kInlineProps) {
    nth(bits_, index(prop)) = bits;
    set_.set(index(prop));

    return;
  }

  std::erase_if(extras_, [&](const Extra& extra) { return extra.prop == prop; });
  extras_.push_back({.prop = prop, .bits = bits, .text = {}});
}

void PropStore::set_str(PropId prop, std::string value) {
  unset(prop);
  extras_.push_back({.prop = prop, .bits = 0, .text = std::move(value)});

  if (index(prop) < kInlineProps) set_.set(index(prop));
}

void PropStore::unset(PropId prop) {
  if (index(prop) < kInlineProps) {
    set_.reset(index(prop));

    nth(bits_, index(prop)) = 0;
  }

  std::erase_if(extras_, [&](const Extra& extra) { return extra.prop == prop; });
}

Tree::Tree() : live_count_(1) {
  paint_marked_.reserve(kMaxPaintMarks);
  ensure_slot(id_index(kRootId));
  nth(slots_, id_index(kRootId)).node = std::make_unique<Node>();
  mark_dirty(id_index(kRootId));
}

Tree::Resolved Tree::resolve(NodeId id) const {
  const std::uint32_t index = id_index(id);

  if (index == 0 || index >= kMaxNodes) return {.status = Lookup::kInvalid, .index = 0};

  if (index >= slots_.size()) return {.status = Lookup::kUnknown, .index = index};
  const Slot& slot = nth(slots_, index);

  if (slot.generation != id_generation(id)) return {.status = Lookup::kStale, .index = index};

  return {.status = slot.node ? Lookup::kOk : Lookup::kUnknown, .index = index};
}

Tree::NewId Tree::check_new(NodeId id) const {
  const std::uint32_t index = id_index(id);

  if (index == 0 || index >= kMaxNodes) return NewId::kInvalid;

  if (index >= slots_.size()) return id_generation(id) == 0 ? NewId::kOk : NewId::kStale;
  const Slot& slot = nth(slots_, index);

  if (slot.node) return NewId::kInUse;

  return slot.generation == id_generation(id) ? NewId::kOk : NewId::kStale;
}

const Node* Tree::node(std::uint32_t index) const {
  return index < slots_.size() ? nth(slots_, index).node.get() : nullptr;
}

NodeId Tree::id_of(std::uint32_t index) const {
  return make_id(index, index < slots_.size() ? nth(slots_, index).generation : 0);
}

bool Tree::contains(std::uint32_t ancestor, std::uint32_t index) const {
  while (index != 0) {
    if (index == ancestor) return true;
    const Node* current = node(index);

    index = current == nullptr ? 0 : current->parent;
  }

  return false;
}

void Tree::begin_batch() {
  in_batch_ = true;
  ++epoch_;
  clear_saved();
  start_ = {
      .live_count = live_count_,
      .frame_seq = frame_seq_,
      .dirty_size = dirty_.size(),
      .freed_size = freed_.size(),
      .layout_pending = layout_pending_,
  };
}

void Tree::commit_batch() {
  in_batch_ = false;
  clear_saved();
}

void Tree::clear_saved() {
  if (saved_.empty()) return;
  std::size_t used = 0;

  for (Saved& saved : saved_) {
    if (saved.node == nullptr) continue;
    *saved.node = std::nullopt;
    spare_.push_back(std::move(saved.node));
    ++used;
  }

  saved_.clear();
  spare_.resize(std::max(used, spare_.size() / 2));
}

void Tree::rollback_batch() {
  for (const Saved& saved : saved_) {
    Slot& slot = nth(slots_, saved.index);

    slot.generation = saved.generation;
    slot.node = nullptr;

    if (saved.node == nullptr) continue;

    // PERF: one allocation for each node that a refused batch had touched.
    if (std::optional<Node>& copy = *saved.node; copy.has_value()) {
      slot.node = std::make_unique<Node>(*std::move(copy));
    }
  }

  // A restored node may be clear or not while a changed ancestor between it and the root was
  // cleared, so every restored path is cleared whole.
  for (const Saved& saved : saved_) {
    for (std::uint32_t at = saved.index; at != 0;) {
      Node* current = nth(slots_, at).node.get();

      if (current == nullptr) break;
      current->bounds.scale = 0;
      at = current->parent;
    }
  }

  // Marks made inside the batch name nodes that may no longer be there.
  paint_all_ = true;
  live_count_ = start_.live_count;
  frame_seq_ = start_.frame_seq;
  dirty_.resize(start_.dirty_size);
  freed_.resize(start_.freed_size);
  layout_pending_ = start_.layout_pending;
  commit_batch();
}

void Tree::ensure_slot(std::uint32_t index) {
  if (index >= slots_.size()) slots_.resize(static_cast<std::size_t>(index) + 1);
}

void Tree::save(std::uint32_t index) {
  Slot& slot = nth(slots_, index);

  if (!in_batch_ || slot.saved_epoch == epoch_) return;
  slot.saved_epoch = epoch_;
  Saved& saved = saved_.emplace_back(index, nullptr, slot.generation);

  if (slot.node == nullptr) return;

  if (spare_.empty()) {
    saved.node = std::make_unique<std::optional<Node>>();
  } else {
    saved.node = std::move(spare_.back());
    spare_.pop_back();
  }

  saved.node->emplace(*slot.node);
}

Node& Tree::edit(std::uint32_t index) {
  save(index);

  return *nth(slots_, index).node;
}

namespace {

/** The paint props that can change how far a subtree reaches: a fill, a border or a shadow makes a
 * box draw (a shadow also reaches past it), a translate or a scale moves it, a clip cuts it, an
 * ellipsis can be wider than the text it ends. */
bool reaches(PropId prop) {
  switch (prop) {
    case PropId::kFill:
    case PropId::kTranslateX:
    case PropId::kTranslateY:
    case PropId::kClip:
    case PropId::kScale:
    case PropId::kScaleX:
    case PropId::kScaleY:
    case PropId::kOriginX:
    case PropId::kOriginY:
    case PropId::kBorderWidth:
    case PropId::kBorderColor:
    case PropId::kShadowColor:
    case PropId::kShadowX:
    case PropId::kShadowY:
    case PropId::kShadowBlur:
    case PropId::kShadowSpread:
    case PropId::kTextOverflow:
      return true;
    default:
      return false;
  }
}

constexpr std::array kTransformProps{
    PropId::kTranslateX, PropId::kTranslateY, PropId::kScale,   PropId::kScaleX,
    PropId::kScaleY,     PropId::kOriginX,    PropId::kOriginY,
};

/** Nothing that was found for the text holds, nor does the layout it had. */
void forget_text(const Node& node) {
  if (node.text_place != nullptr) node.text_place->found = {};
}

bool is_transform_prop(PropId prop) {
  return std::ranges::find(kTransformProps, prop) != kTransformProps.end();
}

}  // namespace

void Tree::refresh_paint_flags(std::uint32_t index) {
  Node& target = *nth(slots_, index).node;

  const bool moved =
      std::ranges::any_of(kTransformProps, [&](PropId prop) { return target.props.has(prop); });

  target.transformed = moved || std::ranges::any_of(target.bindings, [](const LiveBinding& bound) {
                         return is_transform_prop(bound.prop);
                       });

  target.clips = target.props.u32(PropId::kClip) != 0;
}

PaintMark Tree::paint_mark(std::uint32_t index) const {
  return index < paint_marks_.size() ? static_cast<PaintMark>(nth(paint_marks_, index))
                                     : PaintMark::kNone;
}

void Tree::mark_paint(std::uint32_t index, PaintMark mark) {
  if (paint_all_) return;

  if (index >= paint_marks_.size()) {
    paint_marks_.resize(std::max<std::size_t>(slots_.size(), static_cast<std::size_t>(index) + 1));
  }

  std::uint8_t& held = nth(paint_marks_, index);

  if (held == 0) {
    if (paint_marked_.size() >= kMaxPaintMarks) {
      paint_all_ = !planted::active(planted::kMarkCapDropsMarks);

      return;
    }

    paint_marked_.push_back(index);
  }

  held = std::max(held, static_cast<std::uint8_t>(mark));
}

void Tree::mark_text_parent(std::uint32_t index) {
  if (planted::active(planted::kTextNodeSwapUnmarked)) return;

  const Node& target = *nth(slots_, index).node;

  if (target.is_text_node && target.parent != 0) mark_paint(target.parent, PaintMark::kSelf);
}

void Tree::clear_paint_marks() {
  for (const std::uint32_t index : paint_marked_) nth(paint_marks_, index) = 0;

  paint_marked_.clear();
  paint_all_ = false;
}

// A clear node has clear ancestors (paint makes a node only after its children, and every change
// clears the whole path), so the walk stops at the first clear one. Text nodes are never made by
// paint, so they do not stop it.
void Tree::invalidate_bounds(std::uint32_t index) {
  while (index != 0) {
    Node* current = nth(slots_, index).node.get();

    if (current == nullptr) return;

    if (current->bounds.scale == 0 && !current->is_text_node) return;
    current->bounds.scale = 0;
    index = current->parent;
  }
}

void Tree::mark_dirty(std::uint32_t index) {
  Node& target = edit(index);

  invalidate_bounds(index);

  layout_pending_ = true;
  forget_text(target);

  // A text node's change is a change of the lines of the text element that holds it.
  if (target.is_text_node && target.parent != 0) forget_text(edit(target.parent));

  if (target.layout_dirty) return;
  target.layout_dirty = true;
  dirty_.push_back(index);
}

void Tree::create(NodeId id, ElementType type) {
  const std::uint32_t index = id_index(id);

  ensure_slot(index);
  save(index);
  nth(slots_, index).generation = static_cast<std::uint8_t>(id_generation(id));
  nth(slots_, index).node = std::make_unique<Node>();
  nth(slots_, index).node->type = type;
  ++live_count_;
  mark_dirty(index);
}

void Tree::create_text(NodeId id, std::string text) {
  create(id, ElementType::kView);
  Node& created = *nth(slots_, id_index(id)).node;

  created.is_text_node = true;
  created.text = std::move(text);
}

void Tree::kill(std::uint32_t index) {
  save(index);
  nth(slots_, index).node.reset();
  nth(slots_, index).generation = static_cast<std::uint8_t>(nth(slots_, index).generation + 1);
  --live_count_;
  freed_.push_back(index);
  layout_pending_ = true;
}

void Tree::destroy(std::uint32_t index) {
  const std::uint32_t parent = node(index)->parent;

  if (parent != 0) remove(parent, index);
  std::vector<std::uint32_t> pending{index};

  while (!pending.empty()) {
    const std::uint32_t current = pending.back();

    pending.pop_back();
    const std::vector<std::uint32_t> children = node(current)->children;

    pending.insert(pending.end(), children.begin(), children.end());
    kill(current);
  }
}

namespace {

PaintMark mark_of(PropId prop) {
  const bool unmarked =
      (prop == PropId::kOpacity && planted::active(planted::kOpacityParentUnmarked)) ||
      (prop == PropId::kRadius && planted::active(planted::kRadiusClipUnmarked));

  return paint_inherits(prop) && !unmarked ? PaintMark::kSubtree : PaintMark::kSelf;
}

}  // namespace

void Tree::insert(std::uint32_t parent, std::uint32_t child, std::uint32_t before) {
  const std::uint32_t old_parent = node(child)->parent;
  // A planted bug: a move writes no paint mark, so a change of order alone is never repainted.
  const bool unmarked = old_parent != 0 && planted::active(planted::kInsertUnmarked);

  if (unmarked) {
    std::erase(edit(old_parent).children, child);
    mark_dirty(old_parent);
  } else if (old_parent != 0) {
    remove(old_parent, child);
  }

  Node& target = edit(parent);

  const auto position =
      before == 0 ? target.children.end() : std::ranges::find(target.children, before);

  target.children.insert(position, child);
  edit(child).parent = parent;
  mark_dirty(parent);

  if (!unmarked) mark_paint(child, PaintMark::kSubtree);
  mark_text_parent(child);
}

void Tree::remove(std::uint32_t parent, std::uint32_t child) {
  std::erase(edit(parent).children, child);

  // A planted bug (tear T2): the pixels of a removed child are not marked, so a kept frame still
  // shows them.
  if (!planted::active(planted::kStalePaintMark)) mark_paint(child, PaintMark::kSubtree);

  // The text node's own parent link is cleared next, so its element is marked first.
  mark_text_parent(child);
  edit(child).parent = 0;
  mark_dirty(parent);
}

void Tree::clear_group(std::uint32_t index, const PropInfo& info) {
  if (info.group.empty()) return;

  for (const PropInfo& other : kPropInfos) {
    if (other.group == info.group && other.id != info.id) edit(index).props.unset(other.id);
  }
}

void Tree::forget_found(std::uint32_t index, PropId prop) {
  if (prop == PropId::kTextAlign || prop == PropId::kTextOverflow) {
    forget_text(*nth(slots_, index).node);
  }
}

void Tree::set_bits(std::uint32_t index, PropId prop, std::uint32_t bits) {
  const PropInfo& info = prop_info(prop);

  edit(index).props.set_bits(prop, bits);
  clear_group(index, info);
  mark_paint(index, mark_of(prop));
  forget_found(index, prop);

  if (info.layout) mark_dirty(index);

  if (reaches(prop)) {
    refresh_paint_flags(index);

    if (!planted::active(planted::kBoundsNotInvalidated)) invalidate_bounds(index);
  }
}

void Tree::set_str(std::uint32_t index, PropId prop, std::string value) {
  edit(index).props.set_str(prop, std::move(value));
  mark_paint(index, mark_of(prop));

  if (prop_info(prop).layout) mark_dirty(index);

  if (reaches(prop)) {
    refresh_paint_flags(index);
    invalidate_bounds(index);
  }
}

void Tree::unset(std::uint32_t index, PropId prop) {
  edit(index).props.unset(prop);
  mark_paint(index, mark_of(prop));
  forget_found(index, prop);

  if (prop_info(prop).layout) mark_dirty(index);

  if (reaches(prop)) {
    refresh_paint_flags(index);
    invalidate_bounds(index);
  }
}

void Tree::set_text(std::uint32_t index, std::string text) {
  edit(index).text = std::move(text);
  mark_dirty(index);
  mark_text_parent(index);
}

void Tree::set_listen(std::uint32_t index, std::uint32_t mask) { edit(index).listen_mask = mask; }

void Tree::add_binding(std::uint32_t index, const LiveBinding& binding) {
  std::vector<LiveBinding>& bindings = edit(index).bindings;

  const auto same = std::ranges::find_if(
      bindings, [&](const LiveBinding& existing) { return existing.prop == binding.prop; });

  if (same == bindings.end()) {
    bindings.push_back(binding);
  } else {
    *same = binding;
  }

  mark_paint(index, mark_of(binding.prop));
  refresh_paint_flags(index);
  invalidate_bounds(index);
}

void Tree::set_rect(std::uint32_t index, const Rect& rect) {
  Node& target = *nth(slots_, index).node;

  if (target.rect.x == rect.x && target.rect.y == rect.y && target.rect.width == rect.width &&
      target.rect.height == rect.height) {
    return;
  }

  target.rect = rect;

  if (!planted::active(planted::kLayoutShiftUnmarked)) mark_paint(index, PaintMark::kSubtree);
  invalidate_bounds(index);
}

void Tree::set_text_lines(std::uint32_t index, const TextLines& lines) {
  Node& target = *nth(slots_, index).node;

  // PERF: one allocation for a text element, in its first layout.
  if (target.text_place == nullptr) target.text_place = std::make_shared<TextPlace>();
  target.text_place->lines = lines;
  // The layout stays named: most texts have the same one in a box of another width.
  target.text_place->found = {.ref = target.text_place->found.ref};
  invalidate_bounds(index);
}

void Tree::clear_dirty() {
  for (const std::uint32_t index : dirty_) {
    if (nth(slots_, index).node) nth(slots_, index).node->layout_dirty = false;
  }

  dirty_.clear();
  freed_.clear();
  layout_pending_ = false;
}

std::string text_content(const Tree& tree, const Node& element) {
  std::string content;

  for (const std::uint32_t child : element.children) content += tree.node(child)->text;

  return content;
}

}  // namespace scx::tree
