#pragma once

#include <string_view>

namespace scx::gpu {

/** WGSL for instanced rounded rectangles: one SDF per fragment, 1 px antialiasing. */
std::string_view rect_shader();

/** WGSL for glyph quads: one exact atlas texel per pixel (no filter), times the instance color. */
std::string_view glyph_shader();

}  // namespace scx::gpu
