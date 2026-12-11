#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "scx/core/color.h"
#include "scx/core/geometry.h"
#include "scx/platform/window.h"

namespace scx::gpu {

/** A filled rounded rectangle. Coordinates are device pixels, origin top left. */
struct RectInstance {
  Rect rect;
  float radius = 0;
  Color color;
};

/** A textured quad sampling the glyph atlas as coverage, tinted by `color`. */
struct GlyphInstance {
  Rect rect;
  /** Normalized atlas coordinates. */
  Rect uv;
  Color color;
};

/** Everything one frame draws. It is engine-owned data: painting reads nothing else (D-23). */
struct Scene {
  PixelSize viewport;
  Color clear;
  /** Drawn first, in order. */
  std::vector<RectInstance> rects;
  /** Drawn after all rects, in order. */
  std::vector<GlyphInstance> glyphs;
};

/** Which adapter Dawn gave us. */
struct AdapterInfo {
  std::string description;
  std::string backend;
  /** "discrete", "integrated", "software" (the D3D12 WARP adapter) or "unknown". */
  std::string kind;
};

/** Tightly packed RGBA8, row 0 at the top, no row padding. */
struct Image {
  PixelSize size;
  std::vector<std::uint8_t> rgba;
};

/**
 * The Dawn device, the window surface and the two pipelines: instanced rounded rectangles (SDF
 * fragment shader) and glyph quads sampled from an R8 atlas. Use it from one thread.
 *
 * Blending happens in sRGB-encoded space on an 8-bit UNORM target, so colors written in
 * `scx::Color` reach the framebuffer unchanged.
 */
class Renderer {
 public:
  /**
   * Picks the hardware adapter and falls back to the D3D12 WARP adapter when there is none.
   * Setting SCX_GPU_ADAPTER=warp skips the hardware adapter.
   */
  static std::expected<std::unique_ptr<Renderer>, std::string> create(
      const platform::NativeHandle& window, PixelSize size);

  Renderer(const Renderer&) = delete;
  Renderer& operator=(const Renderer&) = delete;
  Renderer(Renderer&&) = delete;
  Renderer& operator=(Renderer&&) = delete;
  ~Renderer();

  const AdapterInfo& adapter() const;

  /** Reconfigures the surface. A zero size pauses rendering until the next resize. */
  void resize(PixelSize size);

  /** Copies the glyph atlas to the GPU. Call it when `AtlasView::version` changes. */
  std::expected<void, std::string> upload_atlas(PixelSize size,
                                                std::span<const std::uint8_t> r8_pixels);

  /**
   * Draws the scene to the window and presents it. With `capture` it also reads the frame back
   * from the window's own swap-chain texture, as the image that was presented. Returns an empty
   * optional when nothing was captured, including when the window is minimized.
   */
  std::expected<std::optional<Image>, std::string> render(const Scene& scene, bool capture);

  /** The first GPU validation or device-lost message since creation, or empty. */
  std::string first_error() const;

 private:
  struct Impl;

  explicit Renderer(std::unique_ptr<Impl> impl);

  std::unique_ptr<Impl> impl_;
};

}  // namespace scx::gpu
