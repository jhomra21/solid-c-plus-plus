#include "scene.h"

#include <optional>
#include <string>

#include "scx/tree/reason.h"

namespace scx::rune_hello {

namespace {

constexpr float kSwitchWidth = 38;
constexpr float kSwitchHeight = 22;
constexpr float kKnobSize = 18;
constexpr float kKnobOffLeft = 2;
constexpr float kKnobOnLeft = 18;
constexpr float kKnobTop = 2;
constexpr float kGap = 16;

std::optional<std::uint32_t> find_key(const tree::Tree& tree, std::uint32_t index,
                                      std::string_view key) {
  const tree::Node* node = tree.node(index);

  if (node == nullptr) return std::nullopt;

  if (const std::string* own = node->props.str(tree::PropId::kKey); own != nullptr && *own == key) {
    return index;
  }

  for (const std::uint32_t child : node->children) {
    if (auto found = find_key(tree, child, key)) return found;
  }

  return std::nullopt;
}

}  // namespace

tree::Element scene(bool on) {
  const Color switch_fill = on ? kAccent : kControlOff;

  auto knob = tree::el()
                  .key("knob")
                  .size(kKnobSize, kKnobSize)
                  .radius(kKnobSize / 2)
                  .fill(kKnob)
                  .absolute(on ? kKnobOnLeft : kKnobOffLeft, kKnobTop);

  auto toggle = tree::el()
                    .key("switch")
                    .size(kSwitchWidth, kSwitchHeight)
                    .radius(kSwitchHeight / 2)
                    .fill(switch_fill)
                    .child(std::move(knob));

  auto title = tree::text(on ? kTitleOn : kTitleOff)
                   .key("title")
                   .font_size(kTitleSize)
                   .font_weight(kTitleWeight)
                   .line_height(kTitleLineHeight)
                   .color(kText);

  return tree::col()
      .key("page")
      .w_full()
      .h_full()
      .center()
      .gap(kGap)
      .fill(kBackground)
      .child(std::move(title))
      .child(std::move(toggle));
}

bool build_scene(tree::Document& document, bool on, std::string& error) {
  const tree::ApplyResult result = tree::build(document, scene(on));

  if (result.status == tree::ApplyStatus::kApplied) return true;
  error = std::string("the scene was refused: ") + std::string(tree::reason_name(result.reason)) +
          ": " + result.detail;

  return false;
}

bool apply_scene(tree::Document& document, bool on) {
  const tree::Tree& tree = document.tree();
  const auto title = find_key(tree, tree::Tree::root_index(), "title");
  const auto toggle = find_key(tree, tree::Tree::root_index(), "switch");
  const auto knob = find_key(tree, tree::Tree::root_index(), "knob");

  if (!title || !toggle || !knob) return false;
  const tree::Node* title_node = tree.node(*title);

  if (title_node->children.empty()) return false;

  tree::OpWriter& writer = document.writer();

  writer.set_text(tree.id_of(title_node->children.front()), on ? kTitleOn : kTitleOff);
  writer.set_color(tree.id_of(*toggle), tree::PropId::kFill,
                   pack_rgba8(on ? kAccent : kControlOff));
  writer.set_f32(tree.id_of(*knob), tree::PropId::kLeft, on ? kKnobOnLeft : kKnobOffLeft);

  return document.commit().status == tree::ApplyStatus::kApplied;
}

}  // namespace scx::rune_hello
