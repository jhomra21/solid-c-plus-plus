#pragma once

#include <atomic>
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
  /** Called by the device-lost callback: the device is gone and every later GPU call fails. */
  void mark_lost(const std::string& message);
  bool lost() const { return lost_.load(std::memory_order_acquire); }
  std::string lost_message() const;

 private:
  mutable std::mutex mutex_;
  std::string first_;
  std::string lost_message_;
  std::atomic<bool> lost_{false};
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
  /**
   * The device can make buffers that are both mappable for writing and Vertex or Uniform (Dawn's
   * BufferMapExtendedUsages). Only Metal on unified memory offers it. The renderer then writes
   * per-frame data straight into such buffers, because wgpuQueueWriteBuffer costs a blit encoder
   * per frame there, and that costs about 72 MB of driver memory at 2880x1800 (D-53).
   */
  bool mappable_instances = false;
  /** The surface is configured with CopySrc, so a presented frame can be read back. */
  bool surface_copy_src = true;
};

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

/**
 * Defined per platform: shows the frame just submitted. Native surfaces present here; the browser
 * presents a canvas by itself when the animation-frame callback returns, and
 * emdawnwebgpu aborts on wgpuSurfacePresent, so the web version does nothing.
 */
void present_frame(const GpuDevice& gpu);

/** Runs Dawn's event loop until `done` becomes true. False on timeout. On the web nothing can
 * block for a callback, so it only reports whether `done` is already true. */
bool pump_events(WGPUInstance instance, const bool& done, int timeout_ms);

std::string to_string(WGPUStringView text);

}  // namespace scx::gpu
