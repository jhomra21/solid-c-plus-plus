#include "scene.h"

namespace scx::hello_tree {

namespace {

tree::Element card(const char* key, const char* label, std::uint32_t fill, float radius) {
  return tree::el().key(key).size(180, 200).fill(rgb(fill)).radius(radius).padding(12).child(
      tree::text(label).font_size(18).color(rgb(0xffffff)));
}

tree::Element header() {
  return tree::row()
      .key("header")
      .height(56)
      .fill(rgb(0x1f2937))
      .padding(16)
      .child(tree::text("scx hello-tree").font_size(22).color(rgb(0xffffff)));
}

tree::Element cards() {
  return tree::row()
      .key("cards")
      .gap(16)
      .padding(16)
      .child(card("card-blue", "Blue", 0x3b82f6, 8))
      .child(card("card-green", "Green", 0x22c55e, 32))
      .child(card("card-orange", "Orange", 0xf97316, 0));
}

tree::Element badge() {
  return tree::el()
      .key("badge")
      .size(56, 28)
      .fill(rgb(0xef4444))
      .radius(14)
      .absolute(150, 100)
      .center()
      .child(tree::text("NEW").font_size(14).color(rgb(0xffffff)));
}

}  // namespace

tree::Element scene() {
  return tree::col().key("page").w_full().h_full().child(header()).child(cards()).child(badge());
}

}  // namespace scx::hello_tree
