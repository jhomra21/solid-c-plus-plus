#pragma once

#include "scx/core/color.h"
#include "scx/tree/builder.h"

namespace scx::hello_tree {

inline constexpr Color kBackground = rgb(0x16181d);

/** The example scene: a header bar, a row of three cards and a badge laid over the first card. */
tree::Element scene();

}  // namespace scx::hello_tree
