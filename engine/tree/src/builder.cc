#include "scx/tree/builder.h"

#include <algorithm>
#include <bit>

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

Element Element::size(float width, float height) && {
  return std::move(*this).width(width).height(height);
}

Element Element::width(float value) && { return std::move(*this).with_f32(PropId::kWidth, value); }

Element Element::height(float value) && {
  return std::move(*this).with_f32(PropId::kHeight, value);
}

Element Element::w_full() && { return std::move(*this).with_f32(PropId::kWidthPercent, 100); }

Element Element::h_full() && { return std::move(*this).with_f32(PropId::kHeightPercent, 100); }

Element Element::fill(const Color& color) && {
  return std::move(*this).with_bits(PropId::kFill, pack_rgba8(color));
}

Element Element::radius(float value) && {
  return std::move(*this).with_f32(PropId::kRadius, value);
}

Element Element::radii(float top_left, float top_right, float bottom_right, float bottom_left) && {
  return std::move(*this)
      .with_f32(PropId::kRadiusTopLeft, top_left)
      .with_f32(PropId::kRadiusTopRight, top_right)
      .with_f32(PropId::kRadiusBottomRight, bottom_right)
      .with_f32(PropId::kRadiusBottomLeft, bottom_left);
}

Element Element::border(float width, const Color& color) && {
  return std::move(*this)
      .with_f32(PropId::kBorderWidth, width)
      .with_bits(PropId::kBorderColor, pack_rgba8(color));
}

Element Element::gradient(const Color& to, float angle_degrees, float from_stop, float to_stop) && {
  return std::move(*this)
      .with_bits(PropId::kGradientTo, pack_rgba8(to))
      .with_f32(PropId::kGradientAngle, angle_degrees)
      .with_f32(PropId::kGradientFromStop, from_stop)
      .with_f32(PropId::kGradientToStop, to_stop);
}

Element Element::shadow(float x, float y, float blur, float spread, const Color& color) && {
  return std::move(*this)
      .with_f32(PropId::kShadowX, x)
      .with_f32(PropId::kShadowY, y)
      .with_f32(PropId::kShadowBlur, blur)
      .with_f32(PropId::kShadowSpread, spread)
      .with_bits(PropId::kShadowColor, pack_rgba8(color));
}

Element Element::opacity(float value) && {
  return std::move(*this).with_f32(PropId::kOpacity, value);
}

Element Element::clip() && { return std::move(*this).with_bits(PropId::kClip, 1); }

Element Element::translate(float x, float y) && {
  return std::move(*this).with_f32(PropId::kTranslateX, x).with_f32(PropId::kTranslateY, y);
}

Element Element::scale(float factor) && {
  return std::move(*this).with_f32(PropId::kScale, factor);
}

Element Element::scale_xy(float x, float y) && {
  return std::move(*this).with_f32(PropId::kScaleX, x).with_f32(PropId::kScaleY, y);
}

Element Element::origin(float x, float y) && {
  return std::move(*this).with_f32(PropId::kOriginX, x).with_f32(PropId::kOriginY, y);
}

Element Element::padding(float value) && {
  return std::move(*this).with_f32(PropId::kPadding, value);
}

Element Element::gap(float value) && { return std::move(*this).with_f32(PropId::kGap, value); }

Element Element::grow(float value) && {
  return std::move(*this).with_f32(PropId::kFlexGrow, value);
}

Element Element::align(AlignItems value) && {
  return std::move(*this).with_bits(PropId::kAlignItems, static_cast<std::uint32_t>(value));
}

Element Element::justify(JustifyContent value) && {
  return std::move(*this).with_bits(PropId::kJustifyContent, static_cast<std::uint32_t>(value));
}

Element Element::direction(FlexDirection value) && {
  return std::move(*this).with_bits(PropId::kFlexDirection, static_cast<std::uint32_t>(value));
}

Element Element::center() && {
  return std::move(*this).align(AlignItems::kCenter).justify(JustifyContent::kCenter);
}

Element Element::absolute(float x, float y) && {
  return std::move(*this)
      .with_bits(PropId::kPositionType, static_cast<std::uint32_t>(PositionType::kAbsolute))
      .with_f32(PropId::kLeft, x)
      .with_f32(PropId::kTop, y);
}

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

Element Element::color(const Color& value) && {
  return std::move(*this).with_bits(PropId::kTextColor, pack_rgba8(value));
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
