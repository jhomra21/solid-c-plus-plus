#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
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

// Rect 16 + radius 4 + Color 16, all 4-byte floats, so no padding. renderer.cc packs it into 12
// floats (pipelines.h kInstanceStride); a new field changes this number and that packing.
static_assert(sizeof(RectInstance) == 36);

/**
 * A textured quad reading the glyph atlas as coverage, tinted by `color`. Each pixel reads the
 * atlas texel under its center, with no filter, so a glyph's pixels do not depend on its place in
 * the atlas (D-50). Glyphs drawn 1:1 read their own texels exactly.
 */
struct GlyphInstance {
  Rect rect;
  /** Normalized atlas coordinates: the glyph's first texel over the atlas side. */
  Rect uv;
  Color color;
};

// rect 16 + uv 16 + Color 16, no padding: the same 48 bytes as pipelines.h kInstanceStride, which
// is the 12 floats renderer.cc packs for a glyph.
static_assert(sizeof(GlyphInstance) == 48);

enum class DrawKind : std::uint8_t { kRects, kGlyphs };

/** A slice of one instance list. Runs are drawn in order, so rects and glyphs can interleave. */
struct DrawRun {
  DrawKind kind = DrawKind::kRects;
  std::uint32_t first = 0;
  std::uint32_t count = 0;
};

// kind 1 + 3 bytes of padding to align first, then first 4 and count 4. Put a new 1-byte field
// after `kind` to use the padding.
static_assert(sizeof(DrawRun) == 12);

/** Everything one frame draws. It is engine-owned data: painting reads nothing else (D-23). */
struct Scene {
  PixelSize viewport;
  Color clear;
  /** Instances in paint order within their own list. */
  std::vector<RectInstance> rects;
  std::vector<GlyphInstance> glyphs;
  /**
   * The draw order across both lists. Empty means all rects, then all glyphs (M1's order). A tree
   * needs runs: a rect painted over a text must hide that text's glyphs.
   */
  std::vector<DrawRun> runs;
};

/** Which Dawn backend to use. kDefault is D3D11 on Windows (D-41) and Metal on macOS. */
enum class Backend : std::uint8_t { kDefault, kD3D12, kD3D11 };

/**
 * Which HLSL compiler Dawn's D3D12 backend uses. kDefault is FXC (d3dcompiler_47.dll, 4.7 MB):
 * it spares the program dxcompiler.dll and dxil.dll (15.8 MB). The D3D11 backend always uses FXC.
 */
enum class ShaderCompiler : std::uint8_t { kDefault, kFxc, kDxc };

/**
 * Device choices that are normally made by the environment. A field left at kDefault reads
 * SCX_GPU_BACKEND (d3d12 or d3d11) or SCX_D3D_COMPILER (fxc or dxc) instead, so a built executable
 * can be switched without a rebuild. A backend the platform lacks makes `create` fail with a
 * message.
 */
struct GpuOptions {
  Backend backend = Backend::kDefault;
  ShaderCompiler compiler = ShaderCompiler::kDefault;
  /**
   * RendererStart runs the setup on a worker thread. SCX_GPU_STARTUP=sync runs it inline instead,
   * for measuring and for tests.
   */
  bool background = true;
};

// Three 1-byte fields, no padding.
static_assert(sizeof(GpuOptions) == 3);

/** Which adapter Dawn gave us. */
struct AdapterInfo {
  std::string description;
  std::string backend;
  /** "discrete", "integrated", "software" (the WARP adapter) or "unknown". */
  std::string kind;
  /** The driver's version string as Dawn reports it, or empty. */
  std::string driver;
  std::uint32_t vendor_id = 0;
  std::uint32_t device_id = 0;
};

/**
 * Where the last render() call spent its time, in nanoseconds. "acquire" and "present" are the two
 * places a frame can wait for the display (Fifo, D-31): a frame limited by vsync shows it there and
 * not in "record" or "submit". Offscreen, both are zero.
 */
struct RenderTiming {
  /** Getting the window's next texture. */
  std::int64_t acquire_ns = 0;
  /** Building the command buffer: packing and uploading the instances, encoding the pass. */
  std::int64_t record_ns = 0;
  /** The queue submit call. */
  std::int64_t submit_ns = 0;
  /** The present call. */
  std::int64_t present_ns = 0;
};

// Four 8-byte fields, no padding.
static_assert(sizeof(RenderTiming) == 32);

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
      const platform::NativeHandle& window, PixelSize size, GpuOptions options = {});

  /**
   * The same device, adapter selection and pipelines with no window: frames are drawn to an
   * offscreen texture of `Scene::viewport` size, and `render(scene, true)` reads it back.
   */
  static std::expected<std::unique_ptr<Renderer>, std::string> create_offscreen(
      GpuOptions options = {});

  Renderer(const Renderer&) = delete;
  Renderer& operator=(const Renderer&) = delete;
  Renderer(Renderer&&) = delete;
  Renderer& operator=(Renderer&&) = delete;
  ~Renderer();

  const AdapterInfo& adapter() const;

  /** Reconfigures the surface. A zero size pauses rendering until the next resize. No-op offscreen.
   */
  void resize(PixelSize size);

  /** Copies the glyph atlas to the GPU. Call it when `AtlasView::version` changes. */
  std::expected<void, std::string> upload_atlas(PixelSize size,
                                                std::span<const std::uint8_t> r8_pixels);

  /**
   * Draws the scene to the window and presents it. With `capture` it also reads the frame back
   * from the window's own swap-chain texture, as the image that was presented. Offscreen, it draws
   * to the offscreen texture and presents nothing. Returns an empty optional when nothing was
   * captured, including when the window is minimized.
   */
  std::expected<std::optional<Image>, std::string> render(const Scene& scene, bool capture);

  /**
   * Makes render(scene, true) start the readback and return at once instead of waiting for it
   * (the web cannot block on a buffer mapping). The image is then taken with take_capture() after
   * the event loop has run.
   */
  void defer_capture(bool deferred);

  /** The deferred capture once its mapping has finished, or an empty optional while it has not. */
  std::expected<std::optional<Image>, std::string> take_capture();

  /** The time split of the most recent render() call. */
  const RenderTiming& last_timing() const;

  /** The first GPU validation or device-lost message since creation, or empty. */
  std::string first_error() const;

  /**
   * How per-frame instance data reaches the GPU: "mapped" (written straight into mapped buffers,
   * Metal, D-53) or "write-buffer" (wgpuQueueWriteBuffer). macOS should say "mapped"; if a Dawn
   * update drops the feature it falls back silently, and this is where that shows.
   */
  std::string_view upload_path() const;

  /** How many frame buffers the mapped upload holds right now. Zero on "write-buffer". */
  std::size_t upload_slots() const;

  /** Frames that used wgpuQueueWriteBuffer because every slot was still in flight. Normally 0. */
  std::size_t upload_busy_fallbacks() const;

 private:
  struct Impl;

  explicit Renderer(std::unique_ptr<Impl> impl);

  static std::expected<std::unique_ptr<Impl>, std::string> make_impl(GpuOptions options);

  friend class RendererStart;

  std::unique_ptr<Impl> impl_;
};

/**
 * The GPU half of Renderer::create, started early. The constructor starts the instance, adapter,
 * device, shader and pipeline work on a worker thread, so the program can create its window, load
 * its font and build its tree meanwhile (a GPU driver takes about 100 ms to load). finish() joins
 * the worker, creates the window's surface on the calling thread and returns the renderer.
 *
 * Threading (D-23): the worker runs only the device and pipeline creation, on data it owns
 * (GpuOptions by value and constant shader text). It never sees a Scene, a Document, a tree or JS
 * state, and the renderer reaches the caller only after the join, so painting still happens on one
 * thread and reads only the engine's own data. Destroying a RendererStart that was not finished
 * joins the worker and drops its result.
 */
class RendererStart {
 public:
  explicit RendererStart(GpuOptions options = {});
  RendererStart(const RendererStart&) = delete;
  RendererStart& operator=(const RendererStart&) = delete;
  RendererStart(RendererStart&&) = delete;
  RendererStart& operator=(RendererStart&&) = delete;
  ~RendererStart();

  /** Waits for the worker, then attaches the window. Call it once, on the window's thread. */
  std::expected<std::unique_ptr<Renderer>, std::string> finish(const platform::NativeHandle& window,
                                                               PixelSize size);

 private:
  struct State;

  std::unique_ptr<State> state_;
};

}  // namespace scx::gpu
