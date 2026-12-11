#include "device.h"

namespace scx::gpu {

SurfaceHandle create_native_surface(WGPUInstance instance, const platform::NativeHandle& window) {
  WGPUSurfaceSourceWindowsHWND source{
      .chain = {.next = nullptr, .sType = WGPUSType_SurfaceSourceWindowsHWND},
      .hinstance = window.instance,
      .hwnd = window.window,
  };

  WGPUSurfaceDescriptor descriptor{};

  descriptor.nextInChain = &source.chain;

  return SurfaceHandle(wgpuInstanceCreateSurface(instance, &descriptor));
}

}  // namespace scx::gpu
