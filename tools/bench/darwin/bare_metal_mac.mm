// The bare Metal baseline for the macOS memory limit (D-53): a window of the same size as scx's,
// animating by clearing each frame, with no Dawn and no scx code. A CVDisplayLink thread calls
// nextDrawable(), as Dawn's surface does, so the footprint left over is what macOS itself costs
// for a window of this size. The bench runs it next to scx and subtracts.
//
//   scx-bare-metal-mac [--seconds S] [--static] [--scale S]
//
// It runs until it is killed (or S seconds pass) and prints the frame count on exit.
#import <AppKit/AppKit.h>
#import <CoreVideo/CoreVideo.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <print>

namespace {

constexpr double kWindowWidth = 1440;
constexpr double kWindowHeight = 900;
constexpr long kClearCycleFrames = 240;
constexpr double kDefaultSeconds = 3600;

std::atomic<long>& frame_count() {
  static std::atomic<long> frames{0};

  return frames;
}

double number_after(int argc, const char* const* argv, const char* flag, double fallback) {
  for (int i = 1; i + 1 < argc; ++i) {
    if (std::strcmp(argv[i], flag) == 0) return std::strtod(argv[i + 1], nullptr);
  }

  return fallback;
}

bool has_flag(int argc, const char* const* argv, const char* flag) {
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], flag) == 0) return true;
  }

  return false;
}

/** What the display link's thread needs; it lives until the process exits. */
struct Target {
  CAMetalLayer* layer = nil;
  id<MTLCommandQueue> queue = nil;
};

/** Set once in main, before the display link starts, and read on its thread. */
Target& shared_target() {
  static Target target;

  return target;
}

void draw(const Target& target) {
  @autoreleasepool {
    const id<CAMetalDrawable> drawable = [target.layer nextDrawable];

    if (drawable == nil) return;
    const long frame = ++frame_count();
    const double t = static_cast<double>(frame % kClearCycleFrames) / kClearCycleFrames;
    MTLRenderPassDescriptor* const pass = [MTLRenderPassDescriptor renderPassDescriptor];

    pass.colorAttachments[0].texture = drawable.texture;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.colorAttachments[0].clearColor = MTLClearColorMake(t, 0.2, 1 - t, 1);

    const id<MTLCommandBuffer> commands = [target.queue commandBuffer];
    const id<MTLRenderCommandEncoder> encoder = [commands renderCommandEncoderWithDescriptor:pass];

    [encoder endEncoding];
    [commands presentDrawable:drawable];
    [commands commit];
  }
}

CVReturn on_display_link(CVDisplayLinkRef /*link*/, const CVTimeStamp* /*now*/,
                         const CVTimeStamp* /*output*/, CVOptionFlags /*flags_in*/,
                         CVOptionFlags* /*flags_out*/, void* /*context*/) {
  draw(shared_target());

  return kCVReturnSuccess;
}

NSWindow* make_window() {
  NSWindow* const window =
      [[NSWindow alloc] initWithContentRect:NSMakeRect(200, 200, kWindowWidth, kWindowHeight)
                                  styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable)
                                    backing:NSBackingStoreBuffered
                                      defer:NO];

  // The title is a process label, not user-facing text.
  window.title = [NSString stringWithFormat:@"%s", "scx-bare-metal"];

  return window;
}

}  // namespace

int main(int argc, char* const* argv) {
  const bool static_only = has_flag(argc, argv, "--static");
  const double seconds = number_after(argc, argv, "--seconds", kDefaultSeconds);

  @autoreleasepool {
    NSApplication* const app = [NSApplication sharedApplication];

    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    NSWindow* const window = make_window();
    const id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    CAMetalLayer* const layer = [CAMetalLayer layer];

    layer.device = device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = YES;
    layer.maximumDrawableCount = 3;
    layer.contentsScale = number_after(argc, argv, "--scale", window.backingScaleFactor);
    NSView* const view =
        [[NSView alloc] initWithFrame:NSMakeRect(0, 0, kWindowWidth, kWindowHeight)];

    view.wantsLayer = YES;
    view.layer = layer;
    window.contentView = view;
    [window makeKeyAndOrderFront:nil];
    [app activateIgnoringOtherApps:YES];

    // Both live until the process exits, so the display link's thread may keep a pointer to them.
    shared_target() = Target{.layer = layer, .queue = [device newCommandQueue]};

    if (static_only) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(),
                     ^{
                       draw(shared_target());
                     });
    } else {
      CVDisplayLinkRef link = nullptr;

      CVDisplayLinkCreateWithActiveCGDisplays(&link);
      CVDisplayLinkSetOutputCallback(link, on_display_link, nullptr);
      CVDisplayLinkStart(link);
    }

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(seconds * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
                     std::println(stderr, "frames {} in {:.1f} s", frame_count().load(), seconds);
                     std::exit(0);
                   });
    [app run];
  }

  return 0;
}
