#pragma once

#include <algorithm>
#include <cmath>

#include "scx/core/geometry.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * Maps a node's local points (origin at its box's top left, logical points) to the window:
 * window = scale * local + offset, per axis. Translate and scale only (D-57), so a transformed box
 * is its own bounding box and clips stay axis-aligned.
 */
struct Frame {
  float sx = 1.0F;
  float sy = 1.0F;
  float tx = 0.0F;
  float ty = 0.0F;
};

/** A node's own transform props, live bindings applied and non-finite values replaced. */
struct NodeTransform {
  float translate_x = 0.0F;
  float translate_y = 0.0F;
  float scale_x = 1.0F;
  float scale_y = 1.0F;
  float origin_x = 0.5F;
  float origin_y = 0.5F;
};

/** A prop's number: the live slot it is bound to when there is one, else the prop itself. */
inline float paint_value(const Node& node, const LiveSlots& live, PropId prop) {
  for (const LiveBinding& binding : node.bindings) {
    if (binding.prop == prop) return (live.get(binding.slot) * binding.scale) + binding.offset;
  }

  return node.props.f32(prop);
}

/** Whether a transform prop of the node (translate, scale or origin) is bound to a live slot. */
bool live_transformed(const Node& node);

/** The transform of a node that has a transform prop set or bound (see Node::transformed). */
NodeTransform transform_with_props(const Node& node, const LiveSlots& live);

/**
 * The node's own transform. With no transform prop set or bound every number would be its schema
 * default, which is the identity (the NodeTransform defaults), so those nodes read no props.
 */
inline NodeTransform transform_of(const Node& node, const LiveSlots& live) {
  if (!node.transformed) return {};

  return transform_with_props(node, live);
}

/**
 * The child frame: a point of the node's box is moved by the node's own transform about its origin
 * (translate outside the scale, as CSS), inside the parent's frame. For an identity transform the
 * arithmetic is exactly parent offset + rect + translate, as paint did before scale existed.
 */
inline Frame child_frame(const Frame& parent, const Node& node, const NodeTransform& own) {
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

/** The box of width x height in local points, through the frame, as a positive-size rectangle. */
inline Rect frame_rect(const Frame& frame, const Rect& local) {
  return {
      .x = frame.sx >= 0.0F ? frame.tx + (frame.sx * local.x)
                            : frame.tx + (frame.sx * (local.x + local.width)),
      .y = frame.sy >= 0.0F ? frame.ty + (frame.sy * local.y)
                            : frame.ty + (frame.sy * (local.y + local.height)),
      .width = std::abs(frame.sx) * local.width,
      .height = std::abs(frame.sy) * local.height,
  };
}

}  // namespace scx::tree
