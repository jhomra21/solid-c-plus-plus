#include "scx/tree/builder.h"

#include <algorithm>
#include <bit>
#include <utility>

#include "scx/tree/schema_info.h"

namespace scx::tree {

Element Element::with_bits(PropId prop, std::uint32_t bits) && {
  style_.push_back({.prop = prop, .bits = bits});

  return std::move(*this);
}

Element Element::with_f32(PropId prop, float value) && {
  return std::move(*this).with_bits(prop, std::bit_cast<std::uint32_t>(value));
}

Element Element::key(std::string_view value) && {
  key_ = std::string(value);

  return std::move(*this);
}

Element Element::width(float value) && { return std::move(*this).with_f32(PropId::kWidth, value); }

Element Element::height(float value) && {
  return std::move(*this).with_f32(PropId::kHeight, value);
}

Element Element::fill(const Color& color) && {
  return std::move(*this).with_bits(PropId::kFill, pack_rgba8(color));
}

Element Element::radius(float value) && {
  return std::move(*this).with_f32(PropId::kRadius, value);
}

Element Element::opacity(float value) && {
  return std::move(*this).with_f32(PropId::kOpacity, value);
}

Element Element::clip() && { return std::move(*this).with_bits(PropId::kClip, 1); }

Element Element::scale(float factor) && {
  return std::move(*this).with_f32(PropId::kScale, factor);
}

Element Element::padding(float value) && {
  return std::move(*this).with_f32(PropId::kPadding, value);
}

Element Element::gap(float value) && { return std::move(*this).with_f32(PropId::kGap, value); }

Element Element::child(Element value) && {
  children_.push_back(std::move(value));

  return std::move(*this);
}

Element Element::font_size(float value) && {
  return std::move(*this).with_f32(PropId::kFontSize, value);
}

Element Element::font_weight(float value) && {
  return std::move(*this).with_f32(PropId::kFontWeight, value);
}

Element Element::line_height(float value) && {
  return std::move(*this).with_f32(PropId::kLineHeight, value);
}

Element Element::text_wrap(TextWrap value) && {
  return std::move(*this).with_bits(PropId::kTextWrap, std::to_underlying(value));
}

Element Element::text_align(TextAlign value) && {
  return std::move(*this).with_bits(PropId::kTextAlign, std::to_underlying(value));
}

Element Element::max_lines(std::uint32_t value) && {
  return std::move(*this).with_bits(PropId::kMaxLines, value);
}

Element Element::text_overflow(TextOverflow value) && {
  return std::move(*this).with_bits(PropId::kTextOverflow, std::to_underlying(value));
}

Element Element::text_direction(Direction value) && {
  return std::move(*this).with_bits(PropId::kDirection, std::to_underlying(value));
}

Element Element::on_press(PressHandler handler) && {
  press_ = std::move(handler);

  return std::move(*this);
}

Element Element::motion(std::uint32_t token) && {
  motion_ = token;

  return std::move(*this);
}

std::vector<StyleEntry> Element::effective_style() const {
  std::vector<StyleEntry> out;

  for (const StyleEntry& entry : style_) {
    const std::string_view group = prop_info(entry.prop).group;

    std::erase_if(out, [&](const StyleEntry& other) {
      return other.prop == entry.prop || (!group.empty() && prop_info(other.prop).group == group);
    });
    out.push_back(entry);
  }

  std::ranges::sort(out, {}, &StyleEntry::prop);

  return out;
}

NodeId Element::emit(OpWriter& writer, NodeId parent) const {
  const NodeId id = writer.allocate_id();

  writer.create(id, type_);

  if (!style_.empty()) writer.set_style_block(id, style_);

  if (key_) writer.set_str(id, PropId::kKey, *key_);

  if (type_ == ElementType::kText) {
    const NodeId content = writer.allocate_id();

    writer.create_text(content, content_);
    writer.insert(id, content);
  }

  for (const Element& element : children_) element.emit(writer, id);
  writer.insert(parent, id);

  return id;
}

Element el() { return Element(ElementType::kView); }

Element col() { return el().direction(FlexDirection::kColumn); }

Element row() { return el().direction(FlexDirection::kRow); }

Element text(std::string_view content) {
  Element element(ElementType::kText);

  element.content_ = std::string(content);

  return element;
}

ApplyResult build(Document& document, const Element& root) {
  root.emit(document.writer(), kRootId);

  return document.commit();
}

}  // namespace scx::tree
