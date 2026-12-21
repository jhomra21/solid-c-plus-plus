#pragma once

#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include "scx/tree/builder.h"
#include "scx/tree/document.h"

namespace scx::tree {

/** What one update did. */
struct UpdateResult {
  /** The new tree is the engine's tree now. False: nothing changed, and `error` says why. */
  bool applied = false;
  std::string error;
  /** The batch the update wrote, when it got that far (an invalid tree writes none). */
  std::optional<ApplyResult> batch;
};

namespace detail {

/** An element the engine has, with its id and what the engine knows about it. */
struct Mounted;

}  // namespace detail

/**
 * Keeps the last Element tree it mounted, with the node id of every element, and turns the next
 * tree into the ops that change one into the other (plan section 2, D-08, D-12). It writes through
 * the document's OpWriter and commits one batch per update, so it is one more writer on the one
 * mutation path.
 *
 * Children under one parent match by key first (same key and same type), then an unkeyed child
 * matches the child at its own position when that is unkeyed and has the same type. Nothing is
 * matched across parents. A matched node writes only the props that changed; a prop it no longer
 * sets is UNSET.
 *
 * The new tree becomes the current one only when the engine applied the batch, so a refused batch
 * leaves the reconciler exactly where the engine is.
 */
class Reconciler {
 public:
  explicit Reconciler(Document* document);
  ~Reconciler();
  Reconciler(const Reconciler&) = delete;
  Reconciler& operator=(const Reconciler&) = delete;
  Reconciler(Reconciler&&) = delete;
  Reconciler& operator=(Reconciler&&) = delete;

  /** Mounts `root` the first time and diffs it against the last tree after that. */
  UpdateResult update(const Element& root);

  /** The press handler of a node, by its full id; nullptr when the node has none or is gone. */
  const PressHandler* press_handler(NodeId id) const;

  bool mounted() const { return current_ != nullptr; }

  /** How many nodes have a press handler in the table (the tear tests check it empties). */
  std::size_t handler_count() const { return handlers_.size(); }

 private:
  Document* document_;
  std::unique_ptr<detail::Mounted> current_;
  // PERF: rebuilt once per applied update, looked up once per press.
  std::unordered_map<NodeId, const PressHandler*> handlers_;
};

}  // namespace scx::tree
