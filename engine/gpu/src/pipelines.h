#pragma once

#include <expected>
#include <span>
#include <string>

#include "device.h"

namespace scx::gpu {

/** Bytes per instance for both pipelines: twelve floats. */
constexpr std::uint64_t kInstanceStride = 48;
constexpr std::uint64_t kGlobalsSize = 16;

/** The two pipelines plus the bind groups and the glyph atlas texture they draw with. */
struct Pipelines {
  RenderPipelineHandle rect;
  RenderPipelineHandle glyph;
  BufferHandle globals;
  BindGroupHandle rect_group;
  SamplerHandle sampler;
  TextureHandle atlas;
  TextureViewHandle atlas_view;
  BindGroupHandle glyph_group;
  PixelSize atlas_size;
  /** The color target format the pipelines were built for. */
  WGPUTextureFormat format = WGPUTextureFormat_BGRA8Unorm;
};

std::expected<Pipelines, std::string> create_pipelines(const GpuDevice& gpu);

/** Creates or replaces the atlas texture and uploads all pixels (one byte per pixel). */
std::expected<void, std::string> upload_atlas(const GpuDevice& gpu, Pipelines& pipelines,
                                              PixelSize size,
                                              std::span<const std::uint8_t> r8_pixels);

}  // namespace scx::gpu
