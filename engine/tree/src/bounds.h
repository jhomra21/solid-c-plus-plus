#pragma once

#include "scx/gpu/instance.h"

namespace scx::tree {

/** Float bounds in device pixels, with a flag for a value that is not a number. */
struct Bounds {
  float left = 0;
  float top = 0;
  float right = 0;
  float bottom = 0;
  bool valid = true;
  bool empty = true;

  void add(float l, float t, float r, float b);
};

/**
 * What an instance can change on screen: its box grown by the antialiased edge (and by a shadow's
 * reach), cut to its clip. Damage tracking and run batching both rely on this being a superset of
 * the pixels the shader writes.
 */
void add_instance(Bounds& into, const gpu::PaintInstance& instance);
void add_instance(Bounds& into, const gpu::GlyphInstance& instance);

}  // namespace scx::tree
