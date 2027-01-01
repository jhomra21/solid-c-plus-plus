#include "pipelines.h"

#include <array>
#include <string_view>
#include <vector>

#include "scx/core/planted.h"
#include "scx/core/startup_trace.h"
#include "scx/gpu/instance.h"
#include "shaders.h"

namespace scx::gpu {

namespace {

ShaderModuleHandle make_module(const GpuDevice& gpu, std::string_view wgsl, const char* label) {
  WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;

  source.code = {.data = wgsl.data(), .length = wgsl.size()};
  WGPUShaderModuleDescriptor descriptor = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;

  descriptor.nextInChain = &source.chain;
  descriptor.label = view_of(label);

  ShaderModuleHandle module(wgpuDeviceCreateShaderModule(gpu.device.get(), &descriptor));

  startup::mark(std::string("gpu_module_") + label);

  return module;
}

WGPUVertexFormat vertex_format(AttributeFormat format) {
  switch (format) {
    case AttributeFormat::kFloat32x4:
      return WGPUVertexFormat_Float32x4;
    case AttributeFormat::kUnorm8x4:
      return WGPUVertexFormat_Unorm8x4;
    case AttributeFormat::kFloat32:
      return WGPUVertexFormat_Float32;
    case AttributeFormat::kUint32:
      return WGPUVertexFormat_Uint32;
  }

  return WGPUVertexFormat_Float32;
}

/** The generated attribute table (instance.h) as WebGPU attributes: the one description of the
 * layout, shared with the C++ struct and the WGSL struct. */
std::vector<WGPUVertexAttribute> vertex_attributes(std::span<const InstanceAttribute> table) {
  std::vector<WGPUVertexAttribute> out;

  out.reserve(table.size());

  for (const InstanceAttribute& entry : table) {
    out.push_back({
        .nextInChain = nullptr,
        .format = vertex_format(entry.format),
        .offset = entry.offset,
        .shaderLocation = entry.location,
    });
  }

  return out;
}

/** One instance-stepped vertex buffer of `stride` bytes with the given attributes. */
RenderPipelineHandle make_pipeline(const GpuDevice& gpu, std::string_view wgsl, const char* label,
                                   std::uint64_t stride,
                                   std::span<const WGPUVertexAttribute> attributes) {
  const ShaderModuleHandle module = make_module(gpu, wgsl, label);

  const WGPUVertexBufferLayout buffer{
      .stepMode = WGPUVertexStepMode_Instance,
      .arrayStride = stride,
      .attributeCount = attributes.size(),
      .attributes = attributes.data(),
  };

  // Premultiplied alpha: the fragment shaders return color * alpha.
  const WGPUBlendComponent over{
      .operation = WGPUBlendOperation_Add,
      .srcFactor = planted::active(planted::kPipelineAlphaTwice) ? WGPUBlendFactor_SrcAlpha
                                                                 : WGPUBlendFactor_One,
      .dstFactor = WGPUBlendFactor_OneMinusSrcAlpha,
  };

  const WGPUBlendState blend{.color = over, .alpha = over};
  WGPUColorTargetState target = WGPU_COLOR_TARGET_STATE_INIT;

  target.format = gpu.format;
  target.blend = &blend;
  target.writeMask = WGPUColorWriteMask_All;
  WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;

  fragment.module = module.get();
  fragment.entryPoint = view_of("fs_main");
  fragment.targetCount = 1;
  fragment.targets = &target;
  WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;

  descriptor.label = view_of(label);
  descriptor.vertex.module = module.get();
  descriptor.vertex.entryPoint = view_of("vs_main");
  descriptor.vertex.bufferCount = 1;
  descriptor.vertex.buffers = &buffer;
  descriptor.primitive.topology = WGPUPrimitiveTopology_TriangleList;
  descriptor.fragment = &fragment;

  return RenderPipelineHandle(wgpuDeviceCreateRenderPipeline(gpu.device.get(), &descriptor));
}

}  // namespace

BindGroupHandle make_rect_group(const GpuDevice& gpu, const Pipelines& pipelines,
                                WGPUBuffer globals) {
  const BindGroupLayoutHandle layout(wgpuRenderPipelineGetBindGroupLayout(pipelines.rect.get(), 0));
  WGPUBindGroupEntry entry = WGPU_BIND_GROUP_ENTRY_INIT;

  entry.binding = 0;
  entry.buffer = globals;
  entry.size = kGlobalsSize;
  WGPUBindGroupDescriptor descriptor = WGPU_BIND_GROUP_DESCRIPTOR_INIT;

  descriptor.layout = layout.get();
  descriptor.entryCount = 1;
  descriptor.entries = &entry;

  return BindGroupHandle(wgpuDeviceCreateBindGroup(gpu.device.get(), &descriptor));
}

BindGroupHandle make_glyph_group(const GpuDevice& gpu, const Pipelines& pipelines,
                                 WGPUBuffer globals) {
  const BindGroupLayoutHandle layout(
      wgpuRenderPipelineGetBindGroupLayout(pipelines.glyph.get(), 0));

  WGPUBindGroupEntry uniform = WGPU_BIND_GROUP_ENTRY_INIT;
  WGPUBindGroupEntry texture = WGPU_BIND_GROUP_ENTRY_INIT;

  uniform.binding = 0;
  uniform.buffer = globals;
  uniform.size = kGlobalsSize;
  texture.binding = 1;
  texture.textureView = pipelines.atlas_view.get();
  const std::array<WGPUBindGroupEntry, 2> entries{uniform, texture};
  WGPUBindGroupDescriptor descriptor = WGPU_BIND_GROUP_DESCRIPTOR_INIT;

  descriptor.layout = layout.get();
  descriptor.entryCount = entries.size();
  descriptor.entries = entries.data();

  return BindGroupHandle(wgpuDeviceCreateBindGroup(gpu.device.get(), &descriptor));
}

namespace {

BufferHandle make_globals(const GpuDevice& gpu) {
  WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;

  descriptor.label = view_of("globals");
  descriptor.size = kGlobalsSize;
  descriptor.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;

  return BufferHandle(wgpuDeviceCreateBuffer(gpu.device.get(), &descriptor));
}

}  // namespace

std::expected<Pipelines, std::string> create_pipelines(const GpuDevice& gpu) {
  Pipelines pipelines;

  pipelines.format = gpu.format;

  const auto rect_attributes = vertex_attributes(kPaintAttributes);
  const auto glyph_attributes = vertex_attributes(kGlyphAttributes);

  pipelines.globals = make_globals(gpu);
  startup::mark("gpu_pipelines_begin");
  pipelines.rect =
      make_pipeline(gpu, rect_shader(), "rect pipeline", kPaintInstanceStride, rect_attributes);
  startup::mark("gpu_rect_pipeline");
  pipelines.glyph =
      make_pipeline(gpu, glyph_shader(), "glyph pipeline", kGlyphInstanceStride, glyph_attributes);
  startup::mark("gpu_glyph_pipeline");

  if (!pipelines.rect || !pipelines.glyph || !pipelines.globals) {
    return std::unexpected("cannot create the render pipelines: " + gpu.errors->first());
  }

  pipelines.rect_group = make_rect_group(gpu, pipelines, pipelines.globals.get());

  return pipelines;
}

std::expected<void, std::string> upload_atlas(const GpuDevice& gpu, Pipelines& pipelines,
                                              PixelSize size,
                                              std::span<const std::uint8_t> r8_pixels) {
  if (r8_pixels.size() != static_cast<std::size_t>(size.width) * size.height) {
    return std::unexpected("upload_atlas: pixel data does not match the size");
  }

  if (!pipelines.atlas || pipelines.atlas_size != size) {
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;

    descriptor.label = view_of("glyph atlas");
    descriptor.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
    descriptor.size = {.width = size.width, .height = size.height, .depthOrArrayLayers = 1};
    descriptor.format = WGPUTextureFormat_R8Unorm;
    pipelines.atlas.reset(wgpuDeviceCreateTexture(gpu.device.get(), &descriptor));
    pipelines.atlas_view.reset(wgpuTextureCreateView(pipelines.atlas.get(), nullptr));
    pipelines.atlas_size = size;
    pipelines.glyph_group = make_glyph_group(gpu, pipelines, pipelines.globals.get());
    ++pipelines.atlas_generation;
  }

  WGPUTexelCopyTextureInfo destination = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;

  destination.texture = pipelines.atlas.get();
  WGPUTexelCopyBufferLayout layout = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;

  layout.bytesPerRow = size.width;
  layout.rowsPerImage = size.height;
  const WGPUExtent3D extent{.width = size.width, .height = size.height, .depthOrArrayLayers = 1};

  wgpuQueueWriteTexture(gpu.queue.get(), &destination, r8_pixels.data(), r8_pixels.size(), &layout,
                        &extent);
  startup::mark("atlas_uploaded");

  return {};
}

}  // namespace scx::gpu
