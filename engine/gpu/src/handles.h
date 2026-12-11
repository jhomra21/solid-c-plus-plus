#pragma once

#include <webgpu/webgpu.h>

#include <utility>

namespace scx::gpu {

/** Owns one reference to a WebGPU object and releases it in the destructor. */
template <typename Handle, void (*Release)(Handle)>
class Owned {
 public:
  Owned() = default;
  explicit Owned(Handle handle) : handle_(handle) {}
  Owned(const Owned&) = delete;
  Owned& operator=(const Owned&) = delete;
  Owned(Owned&& other) noexcept : handle_(std::exchange(other.handle_, nullptr)) {}

  Owned& operator=(Owned&& other) noexcept {
    if (this != &other) reset(std::exchange(other.handle_, nullptr));

    return *this;
  }

  ~Owned() { reset(); }

  Handle get() const { return handle_; }
  explicit operator bool() const { return handle_ != nullptr; }

  void reset(Handle handle = nullptr) {
    if (handle_ != nullptr) Release(handle_);
    handle_ = handle;
  }

 private:
  Handle handle_ = nullptr;
};

using InstanceHandle = Owned<WGPUInstance, wgpuInstanceRelease>;
using AdapterHandle = Owned<WGPUAdapter, wgpuAdapterRelease>;
using DeviceHandle = Owned<WGPUDevice, wgpuDeviceRelease>;
using QueueHandle = Owned<WGPUQueue, wgpuQueueRelease>;
using SurfaceHandle = Owned<WGPUSurface, wgpuSurfaceRelease>;
using BufferHandle = Owned<WGPUBuffer, wgpuBufferRelease>;
using TextureHandle = Owned<WGPUTexture, wgpuTextureRelease>;
using TextureViewHandle = Owned<WGPUTextureView, wgpuTextureViewRelease>;
using SamplerHandle = Owned<WGPUSampler, wgpuSamplerRelease>;
using BindGroupHandle = Owned<WGPUBindGroup, wgpuBindGroupRelease>;
using BindGroupLayoutHandle = Owned<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease>;
using ShaderModuleHandle = Owned<WGPUShaderModule, wgpuShaderModuleRelease>;
using RenderPipelineHandle = Owned<WGPURenderPipeline, wgpuRenderPipelineRelease>;
using CommandEncoderHandle = Owned<WGPUCommandEncoder, wgpuCommandEncoderRelease>;
using CommandBufferHandle = Owned<WGPUCommandBuffer, wgpuCommandBufferRelease>;
using RenderPassHandle = Owned<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease>;

inline WGPUStringView view_of(const char* text) { return {.data = text, .length = WGPU_STRLEN}; }

}  // namespace scx::gpu
