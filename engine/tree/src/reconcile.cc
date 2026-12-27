#include "scx/tree/reconcile.h"

#include <algorithm>
#include <format>
#include <string_view>
#include <unordered_map>
#include <unordered_set>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/reason.h"
#include "scx/tree/schema_info.h"

namespace scx::tree {

namespace detail {

struct Mounted {
  NodeId id = 0;
  ElementType type = ElementType::kView;
  std::optional<std::string> key;
  /** A text element's content, held by one text node. */
  std::string content;
  NodeId text_id = 0;
  std::vector<StyleEntry> style;
  bool pressable = false;
  PressHandler press;
  std::vector<Mounted> kids;
};

}  // namespace detail

namespace {

using detail::Mounted;

/** The first duplicated key among one element's children, anywhere in the tree, or empty. */
std::string find_duplicate_key(const Element& element) {
  std::unordered_set<std::string_view> seen;

  for (const Element& child : element.children()) {
    if (!child.key()) continue;

    if (!seen.insert(*child.key()).second) {
      return std::format("duplicate key \"{}\" under one parent", *child.key());
    }
  }

  for (const Element& child : element.children()) {
    if (std::string nested = find_duplicate_key(child); !nested.empty()) return nested;
  }

  return {};
}

void collect_ids(const Mounted& mounted, std::vector<NodeId>& out) {
  out.push_back(mounted.id);

  if (mounted.text_id != 0) out.push_back(mounted.text_id);

  for (const Mounted& kid : mounted.kids) collect_ids(kid, out);
}

void collect_handlers(const Mounted& mounted,
                      std::unordered_map<NodeId, const PressHandler*>& out) {
  if (mounted.pressable) out.emplace(mounted.id, &mounted.press);

  for (const Mounted& kid : mounted.kids) collect_handlers(kid, out);
}

bool same_identity(const Mounted& old, const Element& next) {
  const bool same_type =
      old.type == next.type() || planted::active(planted::kReconcileTypeChangeKept);

  return same_type && old.key == next.key();
}

/** One update's work: the ops it wrote, and the ids it took and freed. */
class Pass {
 public:
  explicit Pass(OpWriter* writer) : writer_(writer) {}

  /** The root's next state: updated in place when it is the same element, else replaced. */
  Mounted root(const Mounted* old, const Element& next) {
    if (old != nullptr && same_identity(*old, next)) return update_node(*old, next);

    if (old != nullptr) destroy(*old);
    Mounted created = create(next);

    writer_->insert(kRootId, created.id);

    return created;
  }

  const std::vector<NodeId>& allocated() const { return allocated_; }
  const std::vector<NodeId>& destroyed() const { return destroyed_; }

 private:
  NodeId allocate() {
    const NodeId id = writer_->allocate_id();

    allocated_.push_back(id);

    return id;
  }

  void destroy(const Mounted& mounted) {
    writer_->destroy(mounted.id);
    collect_ids(mounted, destroyed_);
  }

  /** Writes the element and everything under it, detached. The caller inserts it. */
  Mounted create(const Element& element) {
    Mounted mounted{
        .id = allocate(),
        .type = element.type(),
        .key = element.key(),
        .content = element.content(),
        .style = element.effective_style(),
        .pressable = static_cast<bool>(element.press()),
        .press = element.press(),
    };

    writer_->create(mounted.id, mounted.type);

    if (!mounted.style.empty()) writer_->set_style_block(mounted.id, mounted.style);

    // A planted bug (tear T2): a text element made by the reconciler has no key.
    const bool dropped =
        mounted.type == ElementType::kText && planted::active(planted::kBuilderTextKeyDropped);

    if (mounted.key && !dropped) writer_->set_str(mounted.id, PropId::kKey, *mounted.key);

    if (mounted.pressable) writer_->listen(mounted.id, kEventPress);

    if (mounted.type == ElementType::kText) {
      mounted.text_id = allocate();
      writer_->create_text(mounted.text_id, mounted.content);
      writer_->insert(mounted.id, mounted.text_id);
    }

    for (const Element& child : element.children()) {
      Mounted kid = create(child);

      writer_->insert(mounted.id, kid.id);
      mounted.kids.push_back(std::move(kid));
    }

    return mounted;
  }

  void write_style_diff(const Mounted& old, const std::vector<StyleEntry>& next) {
    std::vector<StyleEntry> changed;

    for (const StyleEntry& entry : next) {
      const auto before = std::ranges::find(old.style, entry.prop, &StyleEntry::prop);

      if (before == old.style.end() || before->bits != entry.bits) changed.push_back(entry);
    }

    if (!changed.empty()) writer_->set_style_block(old.id, changed);

    for (const StyleEntry& entry : old.style) {
      if (std::ranges::find(next, entry.prop, &StyleEntry::prop) != next.end()) continue;
      const std::string_view group = prop_info(entry.prop).group;

      // Setting one prop of a group removed the others in the engine already.
      const bool replaced = !group.empty() && std::ranges::any_of(next, [&](const StyleEntry& n) {
        return prop_info(n.prop).group == group;
      });

      // A planted bug (tear T2): a reused slot keeps a prop its new element no longer sets.
      if (!replaced && !planted::active(planted::kReconcileSlotReuse))
        writer_->unset(old.id, entry.prop);
    }
  }

  Mounted update_node(const Mounted& old, const Element& element) {
    Mounted mounted{
        .id = old.id,
        .type = old.type,
        .key = old.key,
        .content = element.content(),
        .text_id = old.text_id,
        .style = element.effective_style(),
        .pressable = static_cast<bool>(element.press()),
        .press = element.press(),
    };

    write_style_diff(old, mounted.style);

    if (mounted.pressable != old.pressable) {
      writer_->listen(mounted.id, mounted.pressable ? kEventPress : 0);
    }

    if (mounted.text_id != 0 && mounted.content != old.content &&
        !planted::active(planted::kReconcileTextNotUpdated)) {
      writer_->set_text(mounted.text_id, mounted.content);
    }

    sync_children(mounted, old.kids, element.children());

    return mounted;
  }

  /** Which old child each new child continues (-1: none), and which old children were taken. */
  struct Matches {
    std::vector<int> of_new;
    /** One byte per old child: 1 when a new child took it. */
    std::vector<char> taken;
  };

  /** The old child a new one would take, by key or by position, or none. */
  static std::optional<std::size_t> candidate(
      const std::vector<Mounted>& old,
      const std::unordered_map<std::string_view, std::size_t>& by_key, const Element& child,
      std::size_t at) {
    if (child.key() && planted::active(planted::kReconcileKeyedRecreates)) return std::nullopt;

    if (child.key()) {
      const auto hit = by_key.find(*child.key());

      return hit != by_key.end() ? std::optional<std::size_t>(hit->second) : std::nullopt;
    }

    if (at < old.size() && !nth(old, at).key) return at;

    return std::nullopt;
  }

  /** Only same key and type, or same position when both are unkeyed. */
  static Matches match_children(const std::vector<Mounted>& old, std::span<const Element> next) {
    std::unordered_map<std::string_view, std::size_t> by_key;

    for (std::size_t at = 0; at < old.size(); ++at) {
      const Mounted& node = nth(old, at);

      if (node.key) by_key.emplace(*node.key, at);
    }

    Matches matches{
        .of_new = std::vector<int>(next.size(), -1),
        .taken = std::vector<char>(old.size(), 0),
    };

    for (std::size_t at = 0; at < next.size(); ++at) {
      const auto found = candidate(old, by_key, nth(next, at), at);

      if (found && same_identity(nth(old, *found), nth(next, at))) {
        nth(matches.of_new, at) = static_cast<int>(*found);
        nth(matches.taken, *found) = 1;
      }
    }

    return matches;
  }

  /** Brings the engine's child order to `mounted.kids` with the fewest-looking INSERTs. */
  void place_children(const Mounted& parent, const std::vector<Mounted>& old_kids,
                      const std::vector<char>& taken) {
    std::vector<NodeId> current;

    for (std::size_t at = 0; at < old_kids.size(); ++at) {
      if (nth(taken, at) != 0) current.push_back(nth(old_kids, at).id);
    }

    for (std::size_t at = 0; at < parent.kids.size(); ++at) {
      const NodeId target = nth(parent.kids, at).id;

      if (at < current.size() && nth(current, at) == target) continue;
      writer_->insert(parent.id, target, at < current.size() ? nth(current, at) : 0);

      const auto from = current.begin() + static_cast<std::ptrdiff_t>(std::min(at, current.size()));
      const auto before = std::find(from, current.end(), target);

      if (before != current.end()) current.erase(before);
      current.insert(current.begin() + static_cast<std::ptrdiff_t>(std::min(at, current.size())),
                     target);
    }
  }

  void sync_children(Mounted& parent, const std::vector<Mounted>& old_kids,
                     std::span<const Element> next) {
    const Matches matches = match_children(old_kids, next);

    for (std::size_t at = 0; at < old_kids.size(); ++at) {
      if (nth(matches.taken, at) == 0) destroy(nth(old_kids, at));
    }

    parent.kids.reserve(next.size());

    for (std::size_t at = 0; at < next.size(); ++at) {
      const int match = nth(matches.of_new, at);
      const Element& element = nth(next, at);

      if (match >= 0) {
        parent.kids.push_back(update_node(nth(old_kids, static_cast<std::size_t>(match)), element));
      } else {
        parent.kids.push_back(create(element));
      }
    }

    place_children(parent, old_kids, matches.taken);
  }

  OpWriter* writer_;
  std::vector<NodeId> allocated_;
  std::vector<NodeId> destroyed_;
};

}  // namespace

Reconciler::Reconciler(Document* document) : document_(document) {}

Reconciler::~Reconciler() = default;

const PressHandler* Reconciler::press_handler(NodeId id) const {
  const auto found = handlers_.find(id);

  return found == handlers_.end() ? nullptr : found->second;
}

UpdateResult Reconciler::update(const Element& root) {
  if (std::string duplicate = find_duplicate_key(root); !duplicate.empty()) {
    return {.error = std::move(duplicate)};
  }

  OpWriter& writer = document_->writer();
  Pass pass(&writer);
  auto next = std::make_unique<Mounted>(pass.root(current_.get(), root));
  const bool out_of_ids = writer.error() == WriteError::kOutOfIds;
  const ApplyResult result = document_->commit();

  if (result.status != ApplyStatus::kApplied) {
    // The engine saw none of it: the ids this pass took were never created.
    for (const NodeId id : pass.allocated()) writer.give_back_id(id);

    return {
        .error = out_of_ids ? "the writer ran out of node ids"
                            : std::format("the batch was {}: {}: {}",
                                          result.status == ApplyStatus::kRejected ? "refused"
                                                                                  : "left pending",
                                          reason_name(result.reason), result.detail),
        .batch = result,
    };
  }

  for (const NodeId id : pass.destroyed()) writer.release_id(id);
  current_ = std::move(next);
  handlers_.clear();
  collect_handlers(*current_, handlers_);

  return {.applied = true, .batch = result};
}

}  // namespace scx::tree
