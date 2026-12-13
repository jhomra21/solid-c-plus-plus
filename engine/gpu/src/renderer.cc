#include "scx/gpu/renderer.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <string_view>
#include <thread>

#include "device.h"
#include "frame_slots.h"
#include "pipelines.h"
#include "scx/core/startup_trace.h"

namespace scx::gpu {

namespace {

constexpr std::uint32_t kRowAlignment = 256;
constexpr int kMapTimeoutMs = 20000;

/** What one draw run binds: the buffer region holding its instances and the matching bind group. */
struct InstanceSource {
  WGPUBuffer buffer = nullptr;
  std::uint64_t offset = 0;
  std::uint64_t size = 0;
  WGPUBindGroup group = nullptr;
};

/** A GPU buffer that grows (never shrinks) to hold the instances of a frame. */
struct DynamicBuffer {
  BufferHandle buffer;
  std::uint64_t capacity = 0;
};

void ensure_capacity(const GpuDevice& gpu, DynamicBuffer& target, std::uint64_t needed) {
  if (target.buffer && target.capacity >= needed) return;
  WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;

  target.capacity = grown_capacity(needed);
  descriptor.usage = WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst;
  descriptor.size = target.capacity;
  target.buffer.reset(wgpuDeviceCreateBuffer(gpu.device.get(), &descriptor));
}

void append(std::vector<float>& out, std::initializer_list<float> values) {
  out.insert(out.end(), values.begin(), values.end());
}

/** Packs into `floats`, which keeps its capacity from frame to frame. */
void pack_rects(std::span<const RectInstance> rects, std::vector<float>& floats) {
  floats.clear();
  floats.reserve(rects.size() * 12);

  for (const RectInstance& item : rects) {
    append(floats, {
                       item.rect.x,
                       item.rect.y,
                       item.rect.width,
                       item.rect.height,
                       item.color.r,
                       item.color.g,
                       item.color.b,
                       item.color.a,
                       item.radius,
                       0,
                       0,
                       0,
                   });
  }
}

void pack_glyphs(std::span<const GlyphInstance> glyphs, std::vector<float>& floats) {
  floats.clear();
  floats.reserve(glyphs.size() * 12);

  for (const GlyphInstance& item : glyphs) {
    append(floats, {
                       item.rect.x,
                       item.rect.y,
                       item.rect.width,
                       item.rect.height,
                       item.uv.x,
                       item.uv.y,
                       item.uv.width,
                       item.uv.height,
                       item.color.r,
                       item.color.g,
                       item.color.b,
                       item.color.a,
                   });
  }
}

std::uint32_t padded_row_bytes(std::uint32_t width) {
  const std::uint32_t row = width * 4;

  return (row + kRowAlignment - 1) / kRowAlignment * kRowAlignment;
}

std::int64_t nanoseconds_between(std::chrono::steady_clock::time_point from,
                                 std::chrono::steady_clock::time_point to) {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(to - from).count();
}

struct MapRequest {
  bool done = false;
  WGPUMapAsyncStatus status = WGPUMapAsyncStatus_Error;
};

/** A frame copied to a buffer whose mapping has been asked for and has not been taken yet. */
struct PendingCapture {
  BufferHandle buffer;
  PixelSize size;
  MapRequest request;
};

}  // namespace

struct Renderer::Impl {
  GpuDevice gpu;
  Pipelines pipelines;
  DynamicBuffer rect_buffer;
  DynamicBuffer glyph_buffer;
  /** Used instead of the two DynamicBuffers when the device has mappable_instances. */
  FrameSlots slots;
  /** Where this frame's data is when it went through a slot; null buffer when it did not. */
  FrameBinding bound;
  std::size_t busy_fallbacks = 0;
  std::vector<float> rect_floats;
  std::vector<float> glyph_floats;
  PixelSize configured;
  /** Test hooks, read once from the environment (SCX_TEST_LOSE_DEVICE). Zero is off. */
  std::uint32_t lose_device_at = 0;
  std::uint32_t frames_started = 0;
  RenderTiming timing;
  bool defer_capture = false;
  std::unique_ptr<PendingCapture> pending;

  std::expected<WGPUSurfaceTexture, std::string> acquire(PixelSize size) const;
  /** The window's next texture, or a fresh offscreen texture when there is no surface. */
  std::expected<TextureHandle, std::string> target(PixelSize size);
  BufferHandle copy_to_readback(WGPUCommandEncoder encoder, WGPUTexture texture,
                                PixelSize size) const;
  std::expected<void, std::string> upload_instances(const Scene& scene);
  void lose_device_for_test();
  InstanceSource source_for(DrawKind kind) const;
  void draw_run(WGPURenderPassEncoder pass, const DrawRun& run) const;
  void draw(WGPURenderPassEncoder pass, const Scene& scene) const;
  static void start_map(const BufferHandle& buffer, PixelSize size, MapRequest& request,
                        WGPUCallbackMode mode);
  std::expected<Image, std::string> unpack(const BufferHandle& buffer, PixelSize size) const;
  std::expected<Image, std::string> read_back(const BufferHandle& buffer, PixelSize size) const;
  std::expected<std::optional<Image>, std::string> finish_capture(BufferHandle readback,
                                                                  PixelSize size, bool capture);
  std::expected<std::optional<Image>, std::string> frame(const Scene& scene, bool capture);
};

std::expected<WGPUSurfaceTexture, std::string> Renderer::Impl::acquire(PixelSize size) const {
  for (int attempt = 0; attempt < 2; ++attempt) {
    WGPUSurfaceTexture current{.status = WGPUSurfaceGetCurrentTextureStatus_Error};

    wgpuSurfaceGetCurrentTexture(gpu.surface.get(), &current);

    switch (current.status) {
      case WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal:
      case WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal:
        return current;
      case WGPUSurfaceGetCurrentTextureStatus_Outdated:
      case WGPUSurfaceGetCurrentTextureStatus_Lost:
        if (current.texture != nullptr) wgpuTextureRelease(current.texture);
        configure_surface(gpu, size);
        break;
      default:
        if (current.texture != nullptr) wgpuTextureRelease(current.texture);

        return std::unexpected("cannot get the window's texture (status " +
                               std::to_string(static_cast<int>(current.status)) + ")");
    }
  }

  return std::unexpected("the window's surface stayed outdated after reconfiguring");
}

std::expected<void, std::string> Renderer::Impl::upload_instances(const Scene& scene) {
  pack_rects(scene.rects, rect_floats);
  pack_glyphs(scene.glyphs, glyph_floats);

  const std::array<float, 4> globals{
      static_cast<float>(scene.viewport.width),
      static_cast<float>(scene.viewport.height),
      0,
      0,
  };

  bound = {};

  if (gpu.mappable_instances) {
    auto written = slots.write(gpu, pipelines, globals, rect_floats, glyph_floats);

    if (!written) return std::unexpected(written.error());

    if (*written) {
      bound = **written;

      return {};
    }

    // Every slot is still in flight: this frame goes through wgpuQueueWriteBuffer, so a GPU slower
    // than the loop slows the loop without failing it. Counted, so it is never silent.
    ++busy_fallbacks;
  }

  wgpuQueueWriteBuffer(gpu.queue.get(), pipelines.globals.get(), 0, globals.data(), kGlobalsSize);

  if (!rect_floats.empty()) {
    const std::uint64_t bytes = rect_floats.size() * sizeof(float);

    ensure_capacity(gpu, rect_buffer, bytes);
    wgpuQueueWriteBuffer(gpu.queue.get(), rect_buffer.buffer.get(), 0, rect_floats.data(), bytes);
  }

  if (!glyph_floats.empty()) {
    const std::uint64_t bytes = glyph_floats.size() * sizeof(float);

    ensure_capacity(gpu, glyph_buffer, bytes);
    wgpuQueueWriteBuffer(gpu.queue.get(), glyph_buffer.buffer.get(), 0, glyph_floats.data(), bytes);
  }

  return {};
}

InstanceSource Renderer::Impl::source_for(DrawKind kind) const {
  const bool rects = kind == DrawKind::kRects;
  const DynamicBuffer& instances = rects ? rect_buffer : glyph_buffer;

  if (bound.buffer != nullptr) {
    return rects ? InstanceSource{.buffer = bound.buffer,
                                  .offset = bound.rect_offset,
                                  .size = rect_floats.size() * sizeof(float),
                                  .group = bound.rect_group,
                                 }
                 : InstanceSource{.buffer = bound.buffer,
                                  .offset = bound.glyph_offset,
                                  .size = glyph_floats.size() * sizeof(float),
                                  .group = bound.glyph_group,
                                 };
  }

  return InstanceSource{
      .buffer = instances.buffer.get(),
      .offset = 0,
      .size = instances.capacity,
      .group = rects ? pipelines.rect_group.get() : pipelines.glyph_group.get(),
  };
}

void Renderer::Impl::draw_run(WGPURenderPassEncoder pass, const DrawRun& run) const {
  if (run.count == 0) return;
  const bool rects = run.kind == DrawKind::kRects;
  const InstanceSource source = source_for(run.kind);

  if (source.buffer == nullptr || source.group == nullptr) return;
  wgpuRenderPassEncoderSetPipeline(pass, rects ? pipelines.rect.get() : pipelines.glyph.get());
  wgpuRenderPassEncoderSetBindGroup(pass, 0, source.group, 0, nullptr);
  wgpuRenderPassEncoderSetVertexBuffer(pass, 0, source.buffer, source.offset, source.size);
  wgpuRenderPassEncoderDraw(pass, 6, run.count, 0, run.first);
}

void Renderer::Impl::draw(WGPURenderPassEncoder pass, const Scene& scene) const {
  if (scene.runs.empty()) {
    draw_run(pass, {
                       .kind = DrawKind::kRects,
                       .first = 0,
                       .count = static_cast<std::uint32_t>(scene.rects.size()),
                   });
    draw_run(pass, {
                       .kind = DrawKind::kGlyphs,
                       .first = 0,
                       .count = static_cast<std::uint32_t>(scene.glyphs.size()),
                   });

    return;
  }

  for (const DrawRun& run : scene.runs) {
    const std::size_t available =
        run.kind == DrawKind::kRects ? scene.rects.size() : scene.glyphs.size();

    // A run past the end of its list would read stale instance data, so it is skipped.
    if (static_cast<std::size_t>(run.first) + run.count <= available) draw_run(pass, run);
  }
}

void Renderer::Impl::start_map(const BufferHandle& buffer, PixelSize size, MapRequest& request,
                               WGPUCallbackMode mode) {
  const std::size_t total = static_cast<std::size_t>(padded_row_bytes(size.width)) * size.height;

  const WGPUBufferMapCallbackInfo callback{
      .mode = mode,
      .callback =
          [](WGPUMapAsyncStatus status, WGPUStringView /*message*/, auto* user1, auto* /*user2*/) {
            // SAFETY: userdata1 is a MapRequest that outlives the callback: on the caller's stack
            // for a blocking read, owned by the Renderer for a deferred one.
            auto* result = static_cast<MapRequest*>(user1);

            result->status = status;
            result->done = true;
          },
      .userdata1 = &request,
  };

  wgpuBufferMapAsync(buffer.get(), WGPUMapMode_Read, 0, total, callback);
}

std::expected<Image, std::string> Renderer::Impl::unpack(const BufferHandle& buffer,
                                                         PixelSize size) const {
  const std::uint32_t row_bytes = padded_row_bytes(size.width);
  const std::size_t total = static_cast<std::size_t>(row_bytes) * size.height;

  // SAFETY: the buffer is mapped for reading and holds total bytes.
  const auto* mapped =
      static_cast<const std::uint8_t*>(wgpuBufferGetConstMappedRange(buffer.get(), 0, total));

  Image image{
      .size = size,
      .rgba = std::vector<std::uint8_t>(static_cast<std::size_t>(size.width) * size.height * 4),
  };

  const bool swap_red_blue = gpu.format == WGPUTextureFormat_BGRA8Unorm;

  for (std::uint32_t row = 0; row < size.height; ++row) {
    // Rows in the buffer are padded to 256 bytes; the image is tightly packed.
    const std::uint8_t* source = mapped + (static_cast<std::size_t>(row) * row_bytes);
    std::uint8_t* target = image.rgba.data() + (static_cast<std::size_t>(row) * size.width * 4);

    std::memcpy(target, source, static_cast<std::size_t>(size.width) * 4);

    if (swap_red_blue) {
      for (std::size_t x = 0; x < size.width; ++x) std::swap(target[x * 4], target[(x * 4) + 2]);
    }
  }

  wgpuBufferUnmap(buffer.get());

  return image;
}

std::expected<Image, std::string> Renderer::Impl::read_back(const BufferHandle& buffer,
                                                            PixelSize size) const {
  MapRequest request;

  start_map(buffer, size, request, WGPUCallbackMode_AllowProcessEvents);

  if (!pump_events(gpu.instance.get(), request.done, kMapTimeoutMs) ||
      request.status != WGPUMapAsyncStatus_Success) {
    return std::unexpected("cannot map the readback buffer: " + gpu.errors->first());
  }

  return unpack(buffer, size);
}

std::expected<TextureHandle, std::string> Renderer::Impl::target(PixelSize size) {
  if (gpu.surface) {
    if (configured != size) {
      configure_surface(gpu, size);
      configured = size;
    }

    auto current = acquire(size);

    if (!current) return std::unexpected(current.error());

    return TextureHandle(current->texture);
  }

  WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;

  descriptor.label = view_of("offscreen target");
  descriptor.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
  descriptor.size = {.width = size.width, .height = size.height, .depthOrArrayLayers = 1};
  descriptor.format = gpu.format;
  TextureHandle texture(wgpuDeviceCreateTexture(gpu.device.get(), &descriptor));

  if (!texture)
    return std::unexpected("cannot create the offscreen target: " + gpu.errors->first());

  return texture;
}

BufferHandle Renderer::Impl::copy_to_readback(WGPUCommandEncoder encoder, WGPUTexture texture,
                                              PixelSize size) const {
  WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;

  descriptor.label = view_of("readback");
  descriptor.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
  descriptor.size = static_cast<std::uint64_t>(padded_row_bytes(size.width)) * size.height;
  BufferHandle readback(wgpuDeviceCreateBuffer(gpu.device.get(), &descriptor));
  WGPUTexelCopyTextureInfo source = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
  WGPUTexelCopyBufferInfo destination = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;

  source.texture = texture;
  destination.buffer = readback.get();
  destination.layout.bytesPerRow = padded_row_bytes(size.width);
  destination.layout.rowsPerImage = size.height;
  const WGPUExtent3D extent{.width = size.width, .height = size.height, .depthOrArrayLayers = 1};

  wgpuCommandEncoderCopyTextureToBuffer(encoder, &source, &destination, &extent);

  return readback;
}

namespace {

/** Maps the frame's slot again when the frame ends, however it ends. */
struct SlotRelease {
  explicit SlotRelease(FrameSlots& owner) : slots(owner) {}
  FrameSlots& slots;

  SlotRelease(const SlotRelease&) = delete;
  SlotRelease(SlotRelease&&) = delete;
  SlotRelease& operator=(const SlotRelease&) = delete;
  SlotRelease& operator=(SlotRelease&&) = delete;
  ~SlotRelease() { slots.release(); }
};

/** Presents the window's frame and returns how long the call took; offscreen it does nothing. */
std::int64_t present_surface(const GpuDevice& gpu, std::chrono::steady_clock::time_point since) {
  if (!gpu.surface) return 0;
  present_frame(gpu);

  return nanoseconds_between(since, std::chrono::steady_clock::now());
}

}  // namespace

/** SCX_TEST_LOSE_DEVICE=N: the device is lost at the start of frame N, as a GPU reset would. */
void Renderer::Impl::lose_device_for_test() {
  if (lose_device_at == 0 || ++frames_started != lose_device_at) return;
#ifndef __EMSCRIPTEN__
  // emdawnwebgpu has no wgpuDeviceForceLoss: the hook does nothing in the browser.
  wgpuDeviceForceLoss(gpu.device.get(), WGPUDeviceLostReason_Unknown,
                      view_of("SCX_TEST_LOSE_DEVICE"));
  wgpuInstanceProcessEvents(gpu.instance.get());
#endif
}

std::expected<std::optional<Image>, std::string> Renderer::Impl::frame(const Scene& scene,
                                                                       bool capture) {
  const PixelSize size = scene.viewport;

  timing = {};

  if (size.width == 0 || size.height == 0) return std::optional<Image>{};
  lose_device_for_test();
  const auto frame_start = std::chrono::steady_clock::now();

  startup::mark("acquire_begin");
  auto target_texture = target(size);
  const auto acquired = std::chrono::steady_clock::now();

  startup::mark("acquire_end");

  timing.acquire_ns = nanoseconds_between(frame_start, acquired);

  if (!target_texture) return std::unexpected(target_texture.error());
  const TextureHandle& texture = *target_texture;

  // Before the pass opens, so a failed write never leaves one open. The slot is mapped again once
  // the frame has been submitted, or abandoned.
  const SlotRelease release{slots};

  if (auto uploaded = upload_instances(scene); !uploaded) return std::unexpected(uploaded.error());
  const TextureViewHandle view(wgpuTextureCreateView(texture.get(), nullptr));
  const CommandEncoderHandle encoder(wgpuDeviceCreateCommandEncoder(gpu.device.get(), nullptr));
  WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;

  attachment.view = view.get();
  attachment.loadOp = WGPULoadOp_Clear;
  attachment.storeOp = WGPUStoreOp_Store;
  attachment.clearValue = {.r = scene.clear.r, .g = scene.clear.g, .b = scene.clear.b, .a = 1.0};
  WGPURenderPassDescriptor pass_descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;

  startup::mark("frame_acquired");
  pass_descriptor.colorAttachmentCount = 1;
  pass_descriptor.colorAttachments = &attachment;
  const RenderPassHandle pass(wgpuCommandEncoderBeginRenderPass(encoder.get(), &pass_descriptor));

  draw(pass.get(), scene);
  wgpuRenderPassEncoderEnd(pass.get());

  BufferHandle readback =
      capture ? copy_to_readback(encoder.get(), texture.get(), size) : BufferHandle();

  const CommandBufferHandle commands(wgpuCommandEncoderFinish(encoder.get(), nullptr));
  WGPUCommandBuffer submitted = commands.get();
  const auto recorded = std::chrono::steady_clock::now();

  timing.record_ns = nanoseconds_between(acquired, recorded);
  startup::mark("submit_begin");
  wgpuQueueSubmit(gpu.queue.get(), 1, &submitted);

  const auto submitted_at = std::chrono::steady_clock::now();

  timing.submit_ns = nanoseconds_between(recorded, submitted_at);
  startup::mark("gpu_submitted");

  startup::mark("present_begin");
  timing.present_ns = present_surface(gpu, submitted_at);
  startup::mark("present_returned");

  if (startup::enabled() && gpu.cache) startup::tag("shader_cache", gpu.cache->summary());

  return finish_capture(std::move(readback), size, capture);
}

std::expected<std::optional<Image>, std::string> Renderer::Impl::finish_capture(
    BufferHandle readback, PixelSize size, bool capture) {
  if (!capture) return std::optional<Image>{};

  if (defer_capture) {
    // The web cannot block on a mapping: the page returns to the event loop and takes the image
    // later.
    pending = std::make_unique<PendingCapture>(
        PendingCapture{.buffer = std::move(readback), .size = size});
    start_map(pending->buffer, size, pending->request, WGPUCallbackMode_AllowSpontaneous);

    return std::optional<Image>{};
  }

  auto image = read_back(readback, size);

  if (!image) return std::unexpected(image.error());

  return std::optional<Image>(std::move(*image));
}

Renderer::Renderer(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

Renderer::~Renderer() = default;

namespace {

/** A non-negative number from a test hook's environment variable; unset or malformed is 0. */
std::uint32_t test_count(const char* name) {
  const char* value = std::getenv(name);

  return value == nullptr ? 0 : static_cast<std::uint32_t>(std::strtoul(value, nullptr, 10));
}

}  // namespace

std::expected<std::unique_ptr<Renderer::Impl>, std::string> Renderer::make_impl(
    GpuOptions options) {
  auto gpu = create_device(options);

  if (!gpu) return std::unexpected(gpu.error());
  auto impl = std::make_unique<Renderer::Impl>();

  impl->gpu = std::move(*gpu);
  auto pipelines = create_pipelines(impl->gpu);

  if (!pipelines) return std::unexpected(pipelines.error());
  impl->pipelines = std::move(*pipelines);
  impl->lose_device_at = test_count("SCX_TEST_LOSE_DEVICE");
  impl->slots.hold_for_test(test_count("SCX_TEST_HOLD_SLOTS") != 0);
  startup::tag("upload_path", impl->gpu.mappable_instances ? "mapped" : "write-buffer");

  return impl;
}

std::expected<std::unique_ptr<Renderer>, std::string> Renderer::create(
    const platform::NativeHandle& window, PixelSize size, GpuOptions options) {
  options.background = false;

  return RendererStart(options).finish(window, size);
}

struct RendererStart::State {
  std::thread worker;
  std::expected<std::unique_ptr<Renderer::Impl>, std::string> result =
      std::unexpected("the GPU setup did not run");
  bool finished = false;

  void join() {
    if (worker.joinable()) worker.join();
  }
};

namespace {

bool run_in_background(const GpuOptions& options) {
  const char* named = std::getenv("SCX_GPU_STARTUP");

  if (named != nullptr && std::string_view(named) == "sync") return false;

  return options.background;
}

}  // namespace

RendererStart::RendererStart(GpuOptions options) : state_(std::make_unique<State>()) {
  State* state = state_.get();

  const auto work = [state, options] {
    try {
      state->result = Renderer::make_impl(options);
    } catch (const std::exception& error) {
      state->result = std::unexpected(std::string("GPU setup failed: ") + error.what());
    }
  };

  // The worker writes `result` and nothing else the caller reads before finish() joins it.
  if (run_in_background(options)) {
    state->worker = std::thread(work);
  } else {
    work();
  }
}

RendererStart::~RendererStart() { state_->join(); }

std::expected<std::unique_ptr<Renderer>, std::string> RendererStart::finish(
    const platform::NativeHandle& window, PixelSize size) {
  if (state_->finished) return std::unexpected("RendererStart::finish was called twice");
  state_->finished = true;
  startup::mark("gpu_join_begin");
  state_->join();
  startup::mark("gpu_joined");

  if (!state_->result) return std::unexpected(state_->result.error());
  std::unique_ptr<Renderer::Impl> impl = std::move(*state_->result);

  if (auto attached = attach_surface(impl->gpu, window); !attached) {
    return std::unexpected(attached.error());
  }

  // The pipelines were built before the surface's format was known; D3D and Metal always give
  // BGRA8Unorm, so this rebuild does not run there.
  if (impl->pipelines.format != impl->gpu.format) {
    auto rebuilt = create_pipelines(impl->gpu);

    if (!rebuilt) return std::unexpected(rebuilt.error());
    impl->pipelines = std::move(*rebuilt);
  }

  configure_surface(impl->gpu, size);
  impl->configured = size;

  return std::unique_ptr<Renderer>(new Renderer(std::move(impl)));
}

std::expected<std::unique_ptr<Renderer>, std::string> Renderer::create_offscreen(
    GpuOptions options) {
  auto impl = make_impl(options);

  if (!impl) return std::unexpected(impl.error());

  return std::unique_ptr<Renderer>(new Renderer(std::move(*impl)));
}

const AdapterInfo& Renderer::adapter() const { return impl_->gpu.info; }

void Renderer::resize(PixelSize size) {
  configure_surface(impl_->gpu, size);
  impl_->configured = size;
}

std::expected<void, std::string> Renderer::upload_atlas(PixelSize size,
                                                        std::span<const std::uint8_t> r8_pixels) {
  return scx::gpu::upload_atlas(impl_->gpu, impl_->pipelines, size, r8_pixels);
}

std::expected<std::optional<Image>, std::string> Renderer::render(const Scene& scene,
                                                                  bool capture) {
  return impl_->frame(scene, capture);
}

const RenderTiming& Renderer::last_timing() const { return impl_->timing; }

std::string Renderer::first_error() const { return impl_->gpu.errors->first(); }

std::string_view Renderer::upload_path() const {
  return impl_->gpu.mappable_instances ? "mapped" : "write-buffer";
}

std::size_t Renderer::upload_slots() const { return impl_->slots.size(); }

std::size_t Renderer::upload_busy_fallbacks() const { return impl_->busy_fallbacks; }

void Renderer::defer_capture(bool deferred) { impl_->defer_capture = deferred; }

std::expected<std::optional<Image>, std::string> Renderer::take_capture() {
  if (!impl_->pending || !impl_->pending->request.done) return std::optional<Image>{};
  const std::unique_ptr<PendingCapture> pending = std::move(impl_->pending);

  if (pending->request.status != WGPUMapAsyncStatus_Success) {
    return std::unexpected("cannot map the readback buffer: " + impl_->gpu.errors->first());
  }

  auto image = impl_->unpack(pending->buffer, pending->size);

  if (!image) return std::unexpected(image.error());

  return std::optional<Image>(std::move(*image));
}

}  // namespace scx::gpu
