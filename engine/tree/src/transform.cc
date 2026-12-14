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

bool live_transformed(const Node& node) {
  return node.transformed && std::ranges::any_of(node.bindings, [](const LiveBinding& binding) {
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

NodeTransform transform_with_props(const Node& node, const LiveSlots& live) {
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

}  // namespace scx::tree
