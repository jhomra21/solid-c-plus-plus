#include <algorithm>
#include <cstdlib>
#include <string_view>
#include <vector>

#include "device.h"
#include "scx/core/startup_trace.h"

namespace scx::gpu {

namespace {

/** Only 8-bit UNORM targets: colors are blended in sRGB-encoded space (see scx/core/color.h). */
std::expected<void, std::string> choose_surface_format(GpuDevice& gpu) {
  WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;

  if (wgpuSurfaceGetCapabilities(gpu.surface.get(), gpu.adapter.get(), &caps) !=
      WGPUStatus_Success) {
    return std::unexpected("the surface reports no capabilities");
  }

  const std::vector<WGPUTextureFormat> formats(caps.formats, caps.formats + caps.formatCount);

  const std::vector<WGPUCompositeAlphaMode> alphas(caps.alphaModes,
                                                   caps.alphaModes + caps.alphaModeCount);

  wgpuSurfaceCapabilitiesFreeMembers(caps);
  bool found = false;

  for (const WGPUTextureFormat wanted :
       {WGPUTextureFormat_BGRA8Unorm, WGPUTextureFormat_RGBA8Unorm}) {
    if (!found && std::ranges::find(formats, wanted) != formats.end()) {
      gpu.format = wanted;
      found = true;
    }
  }

  if (!found) return std::unexpected("the surface offers no BGRA8Unorm or RGBA8Unorm format");
  gpu.alpha_mode = std::ranges::find(alphas, WGPUCompositeAlphaMode_Opaque) != alphas.end()
                       ? WGPUCompositeAlphaMode_Opaque
                       : WGPUCompositeAlphaMode_Auto;

  return {};
}

}  // namespace

void ErrorLog::record(const std::string& message) {
  const std::scoped_lock lock(mutex_);

  if (first_.empty()) first_ = message;
}

void ErrorLog::mark_lost(const std::string& message) {
  {
    const std::scoped_lock lock(mutex_);

    lost_message_ = message;
  }

  lost_.store(true, std::memory_order_release);
}

std::string ErrorLog::lost_message() const {
  const std::scoped_lock lock(mutex_);

  return lost_message_;
}

std::string ErrorLog::first() const {
  const std::scoped_lock lock(mutex_);

  return first_;
}

std::string to_string(WGPUStringView text) {
  if (text.data == nullptr) return {};

  return text.length == WGPU_STRLEN ? std::string(text.data) : std::string(text.data, text.length);
}

namespace {

/**
 * Fifo (vsync) unless SCX_PRESENT_MODE names another: "mailbox" or "immediate". A benchmark that
 * wants the cost of a frame without the wait for the display uses one of those; every other run
 * keeps Fifo (D-31).
 */
WGPUPresentMode present_mode() {
  const char* named = std::getenv("SCX_PRESENT_MODE");
  const std::string_view mode = named == nullptr ? std::string_view() : std::string_view(named);

  if (mode == "immediate") return WGPUPresentMode_Immediate;

  if (mode == "mailbox") return WGPUPresentMode_Mailbox;

  return WGPUPresentMode_Fifo;
}

}  // namespace

void configure_surface(const GpuDevice& gpu, PixelSize size) {
  if (!gpu.surface) return;

  if (size.width == 0 || size.height == 0) {
    wgpuSurfaceUnconfigure(gpu.surface.get());

    return;
  }

  WGPUSurfaceConfiguration config = WGPU_SURFACE_CONFIGURATION_INIT;

  config.device = gpu.device.get();
  config.format = gpu.format;
  // CopySrc lets the capture path read the presented frame itself. Without it Dawn on Metal keeps
  // the drawable framebufferOnly; GpuOptions::capture says whether a capture is ever needed.
  config.usage = WGPUTextureUsage_RenderAttachment |
                 (gpu.surface_copy_src ? WGPUTextureUsage_CopySrc : WGPUTextureUsage_None);
  config.width = size.width;
  config.height = size.height;
  config.alphaMode = gpu.alpha_mode;
  config.presentMode = present_mode();
  wgpuSurfaceConfigure(gpu.surface.get(), &config);
  startup::mark("gpu_surface_configured");
}

std::expected<void, std::string> attach_surface(GpuDevice& gpu,
                                                const platform::NativeHandle& window) {
  gpu.surface = create_native_surface(gpu.instance.get(), window);

  if (!gpu.surface) return std::unexpected("cannot create a surface for the window");
  startup::mark("gpu_surface");

  return choose_surface_format(gpu);
}

}  // namespace scx::gpu
