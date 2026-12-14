#include "bench_edit.h"

#include <algorithm>

#include "scx/core/nth.h"
#include "scx/tree/reason.h"

namespace scx::detail {

namespace {

// Two fills that differ from each other and from what a scene is likely to use, so every frame's
// write is a change.
constexpr std::uint32_t kFillA = 0x336699ffU;
constexpr std::uint32_t kFillB = 0x663399ffU;

}  // namespace

void BenchEdit::pick(const tree::Tree& tree) {
  picked_ = true;
  std::vector<std::uint32_t> drawing;
  std::vector<std::uint32_t> pending{tree::Tree::root_index()};

  // Pre-order: a node, then its children in order.
  while (!pending.empty()) {
    const std::uint32_t slot = pending.back();
    const tree::Node* node = tree.node(slot);

    pending.pop_back();

    if (node == nullptr || node->is_text_node) continue;

    // Not the root: moving it moves the whole scene, which is a resize and not an edit.
    if (slot != tree::Tree::root_index() && node->props.has(tree::PropId::kFill)) {
      drawing.push_back(slot);
    }

    pending.insert(pending.end(), node->children.rbegin(), node->children.rend());
  }

  const std::size_t step = std::max<std::size_t>(1, drawing.size() / std::max(1U, count_));

  // Start in the middle of the first step, so the first target is not the first node of the scene.
  for (std::size_t at = step / 2; at < drawing.size() && targets_.size() < count_; at += step) {
    targets_.push_back(tree.id_of(nth(drawing, at)));
  }
}

std::string BenchEdit::apply(tree::Document& document) {
  if (!writes()) return {};

  if (!picked_) pick(document.tree());
  flip_ = !flip_;
  tree::OpWriter& writer = document.writer();

  for (const tree::NodeId id : targets_) {
    if (mode_ == BenchEditMode::kTouch) {
      writer.set_color(id, tree::PropId::kFill, flip_ ? kFillA : kFillB);
    } else {
      writer.set_f32(id, tree::PropId::kTranslateX, flip_ ? 1.0F : 0.0F);
    }
  }

  const tree::ApplyResult result = document.commit();

  if (result.status == tree::ApplyStatus::kApplied) return {};

  return "the bench edit was refused: " + std::string(tree::reason_name(result.reason));
}

}  // namespace scx::detail
