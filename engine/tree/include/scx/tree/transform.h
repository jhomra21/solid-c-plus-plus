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
float paint_value(const Node& node, const LiveSlots& live, PropId prop);

/** Whether a transform prop of the node (translate, scale or origin) is bound to a live slot. */
bool live_transformed(const Node& node);

NodeTransform transform_of(const Node& node, const LiveSlots& live);

/**
 * The child frame: a point of the node's box is moved by the node's own transform about its origin
 * (translate outside the scale, as CSS), inside the parent's frame. For an identity transform the
 * arithmetic is exactly parent offset + rect + translate, as paint did before scale existed.
 */
Frame child_frame(const Frame& parent, const Node& node, const NodeTransform& own);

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
