#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

#include "scx/gpu/renderer.h"

namespace scx::tree {

/** Whether paint runs the batcher: kAuto when it pays (batching_pays), always, or never. */
enum class BatchMode : std::uint8_t { kAuto, kOn, kOff };

/** A frame with fewer draw runs than this is not batched: its draw calls cost less than the pass.
 */
constexpr std::uint32_t kBatchMinRuns = 256;

/** The longest average run (instances per draw run) that is still batched. See the README. */
constexpr std::uint32_t kBatchMaxRunLength = 4;

/**
 * The batcher costs about 75 to 150 ns per instance and each draw run it removes saves about 1 us
 * on Direct3D 11, so it pays when runs are short: many switches for few instances. Both numbers
 * are known before batching.
 */
inline bool batching_pays(std::uint32_t runs, std::size_t instances) {
  return runs >= kBatchMinRuns && instances <= static_cast<std::size_t>(runs) * kBatchMaxRunLength;
}

/**
 * Cuts the number of draw calls of a scene without changing its picture. Paint emits instances in
 * tree order, and a box, its text and its next box alternate between the rect and the glyph
 * pipeline: one draw call per switch, thousands for a screen of labelled cells. Two instances
 * that do not overlap can be drawn in either order, so the batcher gives each instance the first
 * layer (even layers are rects, odd are glyphs) that is after every earlier instance it overlaps,
 * and draws the layers in turn. The bounds it tests are a superset of what the shader writes
 * (damage and batching share them), so overlapping instances keep their order and the result is
 * the same picture, pixel for pixel.
 */
class RunBatcher {
 public:
  /** Writes `tree_order` into `out` with its instances grouped in layers and `runs` set. */
  void batch(const gpu::Scene& tree_order, gpu::Scene& out);

 private:
  struct Item {
    float left = 0;
    float top = 0;
    float right = 0;
    float bottom = 0;
    std::uint32_t layer = 0;
    std::uint32_t index = 0;
    bool glyph = false;
  };

  struct Link {
    std::uint32_t item = 0;
    std::uint32_t next = 0;
  };

  void place(Item& item);
  void insert(const Item& item, std::uint32_t at);
  std::uint32_t floor_layer(const Item& item) const;
  void gather(const gpu::Scene& tree_order);
  void scatter(const gpu::Scene& tree_order, gpu::Scene& out);

  // PERF: scratch kept between frames so a steady-state batch allocates only the output (D-58 F).
  std::vector<Item> items_;
  std::vector<std::uint32_t> heads_;
  std::vector<Link> links_;
  std::vector<std::uint32_t> counts_;
  std::uint32_t columns_ = 0;
  std::uint32_t rows_ = 0;
  float width_ = 0;
  float height_ = 0;
};

}  // namespace scx::tree
