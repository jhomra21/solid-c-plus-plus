#pragma once

#include <chrono>
#include <cstdint>
#include <expected>
#include <optional>
#include <string>

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/damage.h"
#include "scx/tree/document.h"
#include "scx/tree/paint.h"
#include "scx/tree/retained_paint.h"

namespace scx {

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
  /**
   * Compare the frame with the last one (tree/damage.h): last_damage() then says what changed, and
   * a frame with nothing changed is not rendered or presented. A frame that is captured or forced
   * is always drawn. Off: every frame is drawn and nothing is compared (no cost).
   */
  bool track_damage = false;
  bool force = false;
};

/** What the last draw() found: the damage in device pixels, and whether it drew the frame. */
struct FrameDamage {
  tree::PixelRect rect;
  bool drawn = true;
};

/** Where the last draw() spent its time, in nanoseconds. */
struct FrameTimes {
  std::int64_t layout_ns = 0;
  std::int64_t paint_ns = 0;
  /** The atlas upload (when the atlas changed) and the whole of Renderer::render. */
  std::int64_t render_ns = 0;
  /** Comparing the scene with the last one; zero unless FrameSpec::track_damage. */
  std::int64_t damage_ns = 0;
};

/**
 * Layout, paint, atlas upload and render for one document. SCX_BATCH=on or off forces draw-run
 * batching on or off for every frame, to measure with and without (batch.h); unset it is automatic.
 * SCX_DAMAGE_CHECK=1 turns on the damage checking mode (tree/retained_paint.h): a frame whose marks
 * missed a change fails draw() with a message.
 * Windowed and offscreen frames both go through here, so a snapshot shows what a window shows. The
 * three objects are borrowed and must outlive it.
 */
class FrameRenderer {
 public:
  FrameRenderer(tree::Document* document, text::FontEngine* font, gpu::Renderer* renderer);

  /** The captured image, or an empty optional when `capture` was off. */
  std::expected<std::optional<gpu::Image>, std::string> draw(const FrameSpec& spec);

  /** The time split of the most recent draw(). */
  const FrameTimes& last_times() const { return times_; }

  /** What paint did in the most recent draw(). */
  const tree::PaintStats& last_paint() const { return retained_.stats(); }

  /** The damage of the most recent draw(), and whether the frame was drawn (D-57, Q2). */
  const FrameDamage& last_damage() const { return damage_; }

  /** The frame the last kept draw() painted, in tree order. Valid while kept() and until the next
   * draw(). */
  const tree::PaintFrame& kept_frame() const { return retained_.kept_frame(); }

  /** The version of the glyph atlas the renderer holds. */
  std::uint64_t uploaded_atlas_version() const { return atlas_version_; }

  /** What the most recent draw()'s compare did (incremental or full, how much it looked at). */
  const tree::DamageInfo& last_damage_info() const { return retained_.damage_info(); }

  /** Whether the damage checking mode is on (it slows every frame; a measured run must not). */
  bool checking() const { return retained_.checking(); }

  /** Whether a frame is kept from before (forget_damage() and set_document() drop it). */
  bool kept() const { return retained_.kept(); }

  /** The next tracked frame reports the whole viewport: the window was resized or exposed. */
  void forget_damage() { retained_.forget(); }

  /** Draws another document from now on (a reload made a new one). The kept frame is forgotten, so
   * the next one is whole. */
  void set_document(tree::Document* document);

  /** The document the renderer's kept state points at: null after set_document(), until the next
   * draw(). A pointer that is not the app's document means a reload left state behind. */
  const tree::Document* painted_document() const { return retained_.document(); }

 private:
  /** The damage of the frame just painted against the kept one, and whether to draw it. */
  std::expected<void, std::string> compare_with_kept(const FrameSpec& spec,
                                                     const text::AtlasView& atlas,
                                                     std::chrono::steady_clock::time_point painted);

  /** The scene to draw, after the checking mode has looked at it. */
  std::expected<const gpu::Scene*, std::string> checked_scene();

  /** Uploads the glyph atlas when it changed since the last frame. */
  std::expected<void, std::string> upload_atlas(const text::AtlasView& atlas);

  tree::Document* document_;
  text::FontEngine* font_;
  gpu::Renderer* renderer_;
  std::uint64_t atlas_version_ = 0;
  FrameTimes times_;
  tree::RetainedPaint retained_;
  FrameDamage damage_;
};

/** The device size of a logical size: each side rounded to whole pixels, at least one. */
PixelSize device_size(float width, float height, float scale);

}  // namespace scx
