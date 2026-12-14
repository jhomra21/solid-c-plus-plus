#pragma once

#include "scx/tree/schema.h"

namespace scx::tree {

/**
 * Whether changing this prop can change what the node's descendants draw, so the whole subtree is
 * marked and not only the node (tree.h, PaintMark). A prop that paint reads only for the node's own
 * instances is not listed: the default is the safe side for those, and the unsafe side for a new
 * inherited prop. Add a new inherited prop here (and see engine/tree/README.md): the damage check
 * fails the first E2E run that changes it above a drawn child.
 */
constexpr bool paint_inherits(PropId prop) {
  switch (prop) {
    case PropId::kOpacity:
    case PropId::kTranslateX:
    case PropId::kTranslateY:
    case PropId::kScale:
    case PropId::kScaleX:
    case PropId::kScaleY:
    case PropId::kOriginX:
    case PropId::kOriginY:
    case PropId::kClip:
    // A clip takes its radius from these.
    case PropId::kRadius:
    case PropId::kRadiusTopLeft:
    case PropId::kRadiusTopRight:
    case PropId::kRadiusBottomRight:
    case PropId::kRadiusBottomLeft:
      return true;
    default:
      return false;
  }
}

}  // namespace scx::tree
