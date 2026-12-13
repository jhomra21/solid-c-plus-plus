#import <AppKit/AppKit.h>
#import <QuartzCore/CAMetalLayer.h>

#include <cstdlib>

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

  // SCX_MAX_DRAWABLES=2 or 3 caps the swap chain; unset keeps the system's three (README).
  if (const char* named = std::getenv("SCX_MAX_DRAWABLES"); named != nullptr) {
    const long count = std::strtol(named, nullptr, 10);

    if (count == 2 || count == 3) {
      // SAFETY: the isKindOfClass check above proved the layer is a CAMetalLayer.
      static_cast<CAMetalLayer*>(layer).maximumDrawableCount = static_cast<NSUInteger>(count);
    }
  }

  WGPUSurfaceSourceMetalLayer source{
      .chain = {.next = nullptr, .sType = WGPUSType_SurfaceSourceMetalLayer},
      .layer = (__bridge void*)layer,
  };

  WGPUSurfaceDescriptor descriptor{};

  descriptor.nextInChain = &source.chain;

  return SurfaceHandle(wgpuInstanceCreateSurface(instance, &descriptor));
}

}  // namespace scx::gpu
