#include "scx/gpu/renderer.h"

#include <algorithm>
#include <array>
#include <cstring>

#include "device.h"
#include "pipelines.h"

namespace scx::gpu {

namespace {

constexpr std::uint32_t kRowAlignment = 256;
constexpr int kMapTimeoutMs = 20000;
constexpr std::uint64_t kMinInstanceBytes = 4096;

/** A GPU buffer that grows (never shrinks) to hold the instances of a frame. */
struct DynamicBuffer {
  BufferHandle buffer;
  std::uint64_t capacity = 0;
};

std::uint64_t grown_capacity(std::uint64_t needed) {
  std::uint64_t capacity = kMinInstanceBytes;

  while (capacity < needed) capacity *= 2;

  return capacity;
}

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

std::vector<float> pack_rects(std::span<const RectInstance> rects) {
  std::vector<float> floats;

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

  return floats;
}

std::vector<float> pack_glyphs(std::span<const GlyphInstance> glyphs) {
  std::vector<float> floats;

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

  return floats;
}

std::uint32_t padded_row_bytes(std::uint32_t width) {
  const std::uint32_t row = width * 4;

  return (row + kRowAlignment - 1) / kRowAlignment * kRowAlignment;
}

struct MapRequest {
  bool done = false;
  WGPUMapAsyncStatus status = WGPUMapAsyncStatus_Error;
};

}  // namespace

struct Renderer::Impl {
  GpuDevice gpu;
  Pipelines pipelines;
  DynamicBuffer rect_buffer;
  DynamicBuffer glyph_buffer;
  PixelSize configured;

  std::expected<WGPUSurfaceTexture, std::string> acquire(PixelSize size) const;
  void draw(WGPURenderPassEncoder pass, const Scene& scene);
  std::expected<Image, std::string> read_back(const BufferHandle& buffer, PixelSize size) const;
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

void Renderer::Impl::draw(WGPURenderPassEncoder pass, const Scene& scene) {
  const auto rect_floats = pack_rects(scene.rects);
  const auto glyph_floats = pack_glyphs(scene.glyphs);

  const std::array<float, 4> globals{
      static_cast<float>(scene.viewport.width),
      static_cast<float>(scene.viewport.height),
      0,
      0,
  };

  wgpuQueueWriteBuffer(gpu.queue.get(), pipelines.globals.get(), 0, globals.data(), kGlobalsSize);

  if (!scene.rects.empty()) {
    const std::uint64_t bytes = rect_floats.size() * sizeof(float);

    ensure_capacity(gpu, rect_buffer, bytes);
    wgpuQueueWriteBuffer(gpu.queue.get(), rect_buffer.buffer.get(), 0, rect_floats.data(), bytes);
    wgpuRenderPassEncoderSetPipeline(pass, pipelines.rect.get());
    wgpuRenderPassEncoderSetBindGroup(pass, 0, pipelines.rect_group.get(), 0, nullptr);
    wgpuRenderPassEncoderSetVertexBuffer(pass, 0, rect_buffer.buffer.get(), 0, bytes);
    wgpuRenderPassEncoderDraw(pass, 6, static_cast<std::uint32_t>(scene.rects.size()), 0, 0);
  }

  if (!scene.glyphs.empty() && pipelines.glyph_group) {
    const std::uint64_t bytes = glyph_floats.size() * sizeof(float);

    ensure_capacity(gpu, glyph_buffer, bytes);
    wgpuQueueWriteBuffer(gpu.queue.get(), glyph_buffer.buffer.get(), 0, glyph_floats.data(), bytes);
    wgpuRenderPassEncoderSetPipeline(pass, pipelines.glyph.get());
    wgpuRenderPassEncoderSetBindGroup(pass, 0, pipelines.glyph_group.get(), 0, nullptr);
    wgpuRenderPassEncoderSetVertexBuffer(pass, 0, glyph_buffer.buffer.get(), 0, bytes);
    wgpuRenderPassEncoderDraw(pass, 6, static_cast<std::uint32_t>(scene.glyphs.size()), 0, 0);
  }
}

std::expected<Image, std::string> Renderer::Impl::read_back(const BufferHandle& buffer,
                                                            PixelSize size) const {
  MapRequest request;
  const std::uint32_t row_bytes = padded_row_bytes(size.width);
  const std::size_t total = static_cast<std::size_t>(row_bytes) * size.height;

  const WGPUBufferMapCallbackInfo callback{
      .mode = WGPUCallbackMode_AllowProcessEvents,
      .callback =
          [](WGPUMapAsyncStatus status, WGPUStringView /*message*/, auto* user1, auto* /*user2*/) {
            // SAFETY: userdata1 is the MapRequest on the caller's stack, alive until it is done.
            auto* result = static_cast<MapRequest*>(user1);

            result->status = status;
            result->done = true;
          },
      .userdata1 = &request,
  };

  wgpuBufferMapAsync(buffer.get(), WGPUMapMode_Read, 0, total, callback);

  if (!pump_events(gpu.instance.get(), request.done, kMapTimeoutMs) ||
      request.status != WGPUMapAsyncStatus_Success) {
    return std::unexpected("cannot map the readback buffer: " + gpu.errors->first());
  }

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

std::expected<std::optional<Image>, std::string> Renderer::Impl::frame(const Scene& scene,
                                                                       bool capture) {
  const PixelSize size = scene.viewport;

  if (size.width == 0 || size.height == 0) return std::optional<Image>{};

  if (configured != size) {
    configure_surface(gpu, size);
    configured = size;
  }

  auto current = acquire(size);

  if (!current) return std::unexpected(current.error());
  const TextureHandle texture(current->texture);
  const TextureViewHandle view(wgpuTextureCreateView(texture.get(), nullptr));
  const CommandEncoderHandle encoder(wgpuDeviceCreateCommandEncoder(gpu.device.get(), nullptr));
  WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;

  attachment.view = view.get();
  attachment.loadOp = WGPULoadOp_Clear;
  attachment.storeOp = WGPUStoreOp_Store;
  attachment.clearValue = {.r = scene.clear.r, .g = scene.clear.g, .b = scene.clear.b, .a = 1.0};
  WGPURenderPassDescriptor pass_descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;

  pass_descriptor.colorAttachmentCount = 1;
  pass_descriptor.colorAttachments = &attachment;
  const RenderPassHandle pass(wgpuCommandEncoderBeginRenderPass(encoder.get(), &pass_descriptor));

  draw(pass.get(), scene);
  wgpuRenderPassEncoderEnd(pass.get());
  BufferHandle readback;

  if (capture) {
    WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;

    descriptor.label = view_of("readback");
    descriptor.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    descriptor.size = static_cast<std::uint64_t>(padded_row_bytes(size.width)) * size.height;
    readback.reset(wgpuDeviceCreateBuffer(gpu.device.get(), &descriptor));
    WGPUTexelCopyTextureInfo source = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    WGPUTexelCopyBufferInfo destination = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;

    source.texture = texture.get();
    destination.buffer = readback.get();
    destination.layout.bytesPerRow = padded_row_bytes(size.width);
    destination.layout.rowsPerImage = size.height;
    const WGPUExtent3D extent{.width = size.width, .height = size.height, .depthOrArrayLayers = 1};

    wgpuCommandEncoderCopyTextureToBuffer(encoder.get(), &source, &destination, &extent);
  }

  const CommandBufferHandle commands(wgpuCommandEncoderFinish(encoder.get(), nullptr));
  WGPUCommandBuffer submitted = commands.get();

  wgpuQueueSubmit(gpu.queue.get(), 1, &submitted);
  wgpuSurfacePresent(gpu.surface.get());

  if (!capture) return std::optional<Image>{};
  auto image = read_back(readback, size);

  if (!image) return std::unexpected(image.error());

  return std::optional<Image>(std::move(*image));
}

Renderer::Renderer(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

Renderer::~Renderer() = default;

std::expected<std::unique_ptr<Renderer>, std::string> Renderer::create(
    const platform::NativeHandle& window, PixelSize size) {
  auto gpu = create_device(window);

  if (!gpu) return std::unexpected(gpu.error());
  auto impl = std::make_unique<Impl>();

  impl->gpu = std::move(*gpu);
  auto pipelines = create_pipelines(impl->gpu);

  if (!pipelines) return std::unexpected(pipelines.error());
  impl->pipelines = std::move(*pipelines);
  configure_surface(impl->gpu, size);
  impl->configured = size;

  return std::unique_ptr<Renderer>(new Renderer(std::move(impl)));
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

std::string Renderer::first_error() const { return impl_->gpu.errors->first(); }

}  // namespace scx::gpu
