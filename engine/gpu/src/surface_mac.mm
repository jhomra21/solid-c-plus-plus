#import <AppKit/AppKit.h>
#import <QuartzCore/CAMetalLayer.h>

#include "device.h"

namespace scx::gpu {

// Cocoa glue only: find the CAMetalLayer of the window's NSView and hand it to Dawn.
SurfaceHandle create_native_surface(WGPUInstance instance, const platform::NativeHandle& window) {
  if (window.kind != platform::NativeHandle::Kind::kCocoaView || window.window == nullptr) {
    return {};
  }

  // SAFETY: a kCocoaView handle holds the NSView that scx-mac created, alive as long as the window.
  const auto view = (__bridge NSView*)window.window;
  const auto layer = view.layer;

  if (![layer isKindOfClass:[CAMetalLayer class]]) return {};

  WGPUSurfaceSourceMetalLayer source{
      .chain = {.next = nullptr, .sType = WGPUSType_SurfaceSourceMetalLayer},
      .layer = (__bridge void*)layer,
  };

  WGPUSurfaceDescriptor descriptor{};

  descriptor.nextInChain = &source.chain;

  return SurfaceHandle(wgpuInstanceCreateSurface(instance, &descriptor));
}

}  // namespace scx::gpu
