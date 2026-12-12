#pragma once

#include <cstdint>
#include <expected>
#include <optional>
#include <string>

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"
#include "scx/tree/paint.h"

namespace scx::headless {

/** One frame of a document: its logical size, the device scale and the clear color. */
struct FrameSpec {
  float width = 0;
  float height = 0;
  float scale = 1;
  Color clear;
  /** Read the frame back, as an image of the device size. */
  bool capture = false;
  /** Skip nodes that are outside the window (D-46). Off draws every node, for comparison. */
  bool cull = true;
};

/** Where the last draw() spent its time, in nanoseconds. */
struct FrameTimes {
  std::int64_t layout_ns = 0;
  std::int64_t paint_ns = 0;
  /** The atlas upload (when the atlas changed) and the whole of Renderer::render. */
  std::int64_t render_ns = 0;
};

/**
 * Layout, paint, atlas upload and render for one document. Windowed and offscreen frames both go
 * through here, so a snapshot shows what a window shows. The three objects are borrowed and must
 * outlive it.
 */
class FrameRenderer {
 public:
  FrameRenderer(tree::Document* document, text::FontEngine* font, gpu::Renderer* renderer)
      : document_(document), font_(font), renderer_(renderer) {}

  /** The captured image, or an empty optional when `capture` was off. */
  std::expected<std::optional<gpu::Image>, std::string> draw(const FrameSpec& spec);

  /** The time split of the most recent draw(). */
  const FrameTimes& last_times() const { return times_; }

  /** What paint did in the most recent draw(). */
  const tree::PaintStats& last_paint() const { return paint_stats_; }

 private:
  tree::Document* document_;
  text::FontEngine* font_;
  gpu::Renderer* renderer_;
  std::uint64_t atlas_version_ = 0;
  FrameTimes times_;
  tree::PaintStats paint_stats_;
};

/** The device size of a logical size: each side rounded to whole pixels, at least one. */
PixelSize device_size(float width, float height, float scale);

}  // namespace scx::headless
