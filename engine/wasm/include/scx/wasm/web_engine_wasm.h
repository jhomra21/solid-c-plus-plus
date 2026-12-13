#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"

namespace scx::wasm {

/** What the page asks for when it starts the engine. */
struct EngineConfig {
  std::size_t op_words = tree::kDefaultOpWords;
  std::size_t string_bytes = tree::kDefaultStringBytes;
  std::uint32_t atlas_side = text::FontEngine::kDefaultAtlasSide;
  Color clear;
  /** False runs layout and the tree only, with no WebGPU: for tests that need no GPU. */
  bool gpu = true;
  PixelSize pixels;
};

/** The timings of the last frame, in nanoseconds, in the order the page reads them. */
enum class Stat : std::uint8_t {
  kLayout,
  kPaint,
  kRender,
  kAcquire,
  kRecord,
  kSubmit,
  kApply,
  kVisited,
  kCulled,
  kEmitted,
  kGlyphs,
  kCount,
};

/**
 * The engine inside the browser (plan section 2): the same Document, FontEngine, FrameRenderer and
 * Renderer the native examples use, behind the C functions of exports_wasm.cc. JS builds ops into
 * the document's own buffers, so no copy crosses the boundary. One page owns one engine.
 */
class WebEngine {
 public:
  static std::expected<std::unique_ptr<WebEngine>, std::string> create(
      const EngineConfig& config, std::vector<text::FontData> fonts);

  tree::Document& document() { return document_; }
  const tree::Document& document() const { return document_; }

  /** The logical size and scale layout and paint use. Resizes the canvas when the pixels change. */
  void set_viewport(float width, float height, float scale);

  tree::ApplyResult apply();

  /** Applies, lays out and writes [x, y, width, height] in window points. False for an unknown id.
   */
  bool measure(std::uint32_t id, std::array<double, 4>& rect);

  /** The rect of the first element with this key, relative to its parent. */
  bool key_rect(const std::string& key, std::array<double, 4>& rect) const;

  /** Lays out for the viewport without drawing. */
  void layout();

  /** Layout, paint and render one frame. Needs the GPU. */
  std::expected<void, std::string> frame();

  /** The tree as JSON, after layout. */
  std::string dump();

  /** Makes the next frame() read its own render target back (see Renderer::defer_capture). */
  void request_capture();

  /** The captured frame once the GPU has finished, or nullptr; the bytes are RGBA8, tightly packed.
   */
  const gpu::Image* capture();

  double stat(Stat which) const;

  const gpu::AdapterInfo* adapter() const;
  std::string gpu_error() const;

 private:
  WebEngine(const EngineConfig& config, text::FontEngine font);

  EngineConfig config_;
  tree::Document document_;
  text::FontEngine font_;
  std::unique_ptr<gpu::Renderer> renderer_;
  std::unique_ptr<headless::FrameRenderer> frames_;
  bool capture_next_ = false;
  std::optional<gpu::Image> captured_;
  float width_ = 0;
  float height_ = 0;
  float scale_ = 1;
  std::array<double, static_cast<std::size_t>(Stat::kCount)> stats_{};
};

}  // namespace scx::wasm
