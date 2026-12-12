#pragma once

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/live_slots.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * Turns a laid-out tree into the scene one frame draws. It reads the tree and nothing else (D-23).
 * Nodes are walked parent first, children in order, and every fill and every text becomes an
 * instance in that order, so a node painted later covers an earlier one, text included.
 * "scale" is device pixels per logical point.
 *
 * Three paint props are read here and never by layout, so they can change every frame with no
 * layout and no op: translate_x and translate_y shift a node and its subtree, fill_level cuts the
 * fill from the top. Each can be bound to a live slot (BIND_LIVE), and the slot's value
 * (slot * scale + offset) then replaces the prop's. Nothing is clipped or culled: every node is
 * emitted, on screen or not.
 */
gpu::Scene paint(const Tree& tree, const LiveSlots& live, text::FontEngine& font,
                 PixelSize viewport, float scale, const Color& clear);

}  // namespace scx::tree
