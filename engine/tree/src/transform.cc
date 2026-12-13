#include "scx/tree/transform.h"

#include <algorithm>

namespace scx::tree {

namespace {

bool bound(const Node& node, PropId prop) {
  return std::ranges::any_of(node.bindings,
                             [prop](const LiveBinding& binding) { return binding.prop == prop; });
}

float finite_or(float value, float fallback) { return std::isfinite(value) ? value : fallback; }

}  // namespace

float paint_value(const Node& node, const LiveSlots& live, PropId prop) {
  for (const LiveBinding& binding : node.bindings) {
    if (binding.prop == prop) return (live.get(binding.slot) * binding.scale) + binding.offset;
  }

  return node.props.f32(prop);
}

bool live_transformed(const Node& node) {
  return std::ranges::any_of(node.bindings, [](const LiveBinding& binding) {
    switch (binding.prop) {
      case PropId::kTranslateX:
      case PropId::kTranslateY:
      case PropId::kScale:
      case PropId::kScaleX:
      case PropId::kScaleY:
      case PropId::kOriginX:
      case PropId::kOriginY:
        return true;
      default:
        return false;
    }
  });
}

NodeTransform transform_of(const Node& node, const LiveSlots& live) {
  const auto number = [&](PropId prop, float fallback) {
    return finite_or(paint_value(node, live, prop), fallback);
  };

  const float uniform = number(PropId::kScale, 1.0F);

  const auto axis = [&](PropId prop) {
    return node.props.has(prop) || bound(node, prop) ? number(prop, uniform) : uniform;
  };

  return {
      .translate_x = number(PropId::kTranslateX, 0.0F),
      .translate_y = number(PropId::kTranslateY, 0.0F),
      .scale_x = axis(PropId::kScaleX),
      .scale_y = axis(PropId::kScaleY),
      .origin_x = number(PropId::kOriginX, 0.5F),
      .origin_y = number(PropId::kOriginY, 0.5F),
  };
}

Frame child_frame(const Frame& parent, const Node& node, const NodeTransform& own) {
  // A point c of the node's box is at rect + c in the parent. The node's transform moves it to
  // origin + scale * (rect + c - origin) + translate, which is scale * c plus the offset below.
  const float grow_x = (1.0F - own.scale_x) * own.origin_x * node.rect.width;
  const float grow_y = (1.0F - own.scale_y) * own.origin_y * node.rect.height;

  return {
      .sx = parent.sx * own.scale_x,
      .sy = parent.sy * own.scale_y,
      .tx = ((parent.tx + (parent.sx * node.rect.x)) + (parent.sx * own.translate_x)) +
            (parent.sx * grow_x),
      .ty = ((parent.ty + (parent.sy * node.rect.y)) + (parent.sy * own.translate_y)) +
            (parent.sy * grow_y),
  };
}

}  // namespace scx::tree
