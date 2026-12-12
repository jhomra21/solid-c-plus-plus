#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <mutex>
#include <string>

#include "handles.h"
#include "scx/gpu/renderer.h"
#include "shader_cache.h"

namespace scx::gpu {

/** The first error Dawn reported. Dawn's callbacks write it, possibly from another thread. */
class ErrorLog {
 public:
  void record(const std::string& message);
  std::string first() const;

 private:
  mutable std::mutex mutex_;
  std::string first_;
};

/** Dawn's instance, adapter, device and window surface. Members are declared in release order. */
struct GpuDevice {
  std::unique_ptr<ErrorLog> errors = std::make_unique<ErrorLog>();
  /** Dawn's cache callbacks point at it, so it is released after the device. May be null. */
  std::unique_ptr<ShaderCache> cache;
  InstanceHandle instance;
  SurfaceHandle surface;
  AdapterHandle adapter;
  DeviceHandle device;
  QueueHandle queue;
  AdapterInfo info;
  WGPUTextureFormat format = WGPUTextureFormat_BGRA8Unorm;
  WGPUCompositeAlphaMode alpha_mode = WGPUCompositeAlphaMode_Auto;
};

/**
 * Dawn's RequestAdapterOptionsLUID (a C++ struct in dawn/native/D3DBackend.h, absent from webgpu.h)
 * with the same layout: a chained struct followed by a Windows LUID.
 */
struct AdapterLuidChain {
  WGPUChainedStruct chain{.next = nullptr, .sType = WGPUSType_RequestAdapterOptionsLUID};
  std::uint32_t luid_low = 0;
  std::int32_t luid_high = 0;
};

/**
 * Defined per platform: points the options at the operating system software adapter (WARP on
 * Windows), because Dawn D3D12 backend returns nothing for forceFallbackAdapter. False when the
 * platform has none.
 */
bool select_software_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage);

/**
 * Defined per platform: points the options at the one hardware GPU the operating system prefers for
 * a high-performance app, found without loading any GPU driver. Dawn then examines only that
 * adapter, not every GPU in the machine. False when the platform cannot say (macOS, or no
 * hardware adapter): the caller then lets Dawn enumerate.
 */
bool select_hardware_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage);

/** Defined per platform: wraps the window's native handle in a Dawn surface. */
SurfaceHandle create_native_surface(WGPUInstance instance, const platform::NativeHandle& window);

/**
 * Instance, adapter and device, with no surface: it can run on any thread, and a window need not
 * exist yet. The format is BGRA8Unorm until attach_surface chooses one.
 */
std::expected<GpuDevice, std::string> create_device(GpuOptions options);

/** Creates the window's surface and picks its format. Call it on the thread that owns the window.
 */
std::expected<void, std::string> attach_surface(GpuDevice& gpu,
                                                const platform::NativeHandle& window);

/** Configures the surface for a size. A zero size unconfigures it. Does nothing without a surface.
 */
void configure_surface(const GpuDevice& gpu, PixelSize size);

/** Runs Dawn's event loop until `done` becomes true. False on timeout. */
bool pump_events(WGPUInstance instance, const bool& done, int timeout_ms);

std::string to_string(WGPUStringView text);

}  // namespace scx::gpu
