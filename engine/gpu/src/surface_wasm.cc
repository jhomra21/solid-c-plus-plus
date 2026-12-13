#include "device.h"

namespace scx::gpu {

namespace {

/** The canvas the page must provide: <canvas id="scx-canvas">. */
constexpr const char* kCanvasSelector = "#scx-canvas";

}  // namespace

SurfaceHandle create_native_surface(WGPUInstance instance,
                                    const platform::NativeHandle& /*window*/) {
  WGPUEmscriptenSurfaceSourceCanvasHTMLSelector source =
      WGPU_EMSCRIPTEN_SURFACE_SOURCE_CANVAS_HTML_SELECTOR_INIT;

  source.selector = view_of(kCanvasSelector);
  WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;

  descriptor.nextInChain = &source.chain;

  return SurfaceHandle(wgpuInstanceCreateSurface(instance, &descriptor));
}

}  // namespace scx::gpu
