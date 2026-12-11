#pragma once

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/**
 * Turns a laid-out tree into the scene one frame draws. It reads the tree and nothing else (D-23).
 * Nodes are walked parent first, children in order, and every fill and every text becomes an
 * instance in that order, so a node painted later covers an earlier one, text included.
 * `scale` is device pixels per logical point.
 */
gpu::Scene paint(const Tree& tree, text::FontEngine& font, PixelSize viewport, float scale,
                 const Color& clear);

}  // namespace scx::tree
