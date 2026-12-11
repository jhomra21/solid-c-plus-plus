#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>

#include <memory>
#include <string>

#include "scx/platform/window.h"
#include "window_state.h"

// Cocoa glue only. Metrics, event de-duplication and every other decision live in window_state.cc.

@interface ScxView : NSView
@property(nonatomic, copy) void (^onGeometryChange)();
@end

@implementation ScxView

- (BOOL)wantsUpdateLayer {
  return YES;
}

- (BOOL)isOpaque {
  return YES;
}

- (void)updateLayer {
}

// The layer is a CAMetalLayer tagged sRGB, so the 8-bit values we write are shown as written.
- (CALayer*)makeBackingLayer {
  CAMetalLayer* layer = [CAMetalLayer layer];

  layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
  layer.opaque = YES;
  CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);

  layer.colorspace = srgb;
  CGColorSpaceRelease(srgb);

  return layer;
}

- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];

  if (self.window != nil) self.layer.contentsScale = self.window.backingScaleFactor;

  if (self.onGeometryChange != nil) self.onGeometryChange();
}

- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];

  if (self.onGeometryChange != nil) self.onGeometryChange();
}

@end

@interface ScxWindowDelegate : NSObject <NSWindowDelegate>
@property(nonatomic, copy) void (^onCloseRequest)();
@end

@implementation ScxWindowDelegate

// The window stays open until the app calls request_close(), as on Windows.
- (BOOL)windowShouldClose:(NSWindow*)sender {
  if (self.onCloseRequest != nil) self.onCloseRequest();

  return NO;
}

@end

namespace scx::platform {

namespace {

/** Makes the process a regular foreground app, once, so a window can appear and take focus. */
void start_application() {
  static const bool kStarted = [] {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp finishLaunching];

    return true;
  }();

  (void)kStarted;
}

class CocoaWindow final : public Window {
 public:
  static std::expected<std::unique_ptr<CocoaWindow>, std::string> create(const WindowSpec& spec);

  CocoaWindow(const CocoaWindow&) = delete;
  CocoaWindow& operator=(const CocoaWindow&) = delete;
  CocoaWindow(CocoaWindow&&) = delete;
  CocoaWindow& operator=(CocoaWindow&&) = delete;

  ~CocoaWindow() override { request_close(); }

  WindowMetrics metrics() const override { return make_metrics(geometry()); }
  NativeHandle native_handle() const override;
  bool is_open() const override { return window_ != nil; }
  void request_close() override;
  std::vector<Event> poll_events() override;

 private:
  CocoaWindow() = default;

  WindowGeometry geometry() const;
  void attach(const WindowSpec& spec);

  NSWindow* window_ = nil;
  ScxView* view_ = nil;
  ScxWindowDelegate* delegate_ = nil;
  EventQueue events_;
};

WindowGeometry CocoaWindow::geometry() const {
  if (window_ == nil) return {};
  const NSSize size = view_.bounds.size;

  return {.width = size.width, .height = size.height, .scale = window_.backingScaleFactor};
}

void CocoaWindow::attach(const WindowSpec& spec) {
  const NSRect content = NSMakeRect(0, 0, spec.width, spec.height);

  const NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                  NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;

  window_ = [[NSWindow alloc] initWithContentRect:content
                                        styleMask:style
                                          backing:NSBackingStoreBuffered
                                            defer:NO];
  // The window is owned by this object; AppKit must not release it again on close.
  window_.releasedWhenClosed = NO;

  if (NSString* const title = [NSString stringWithUTF8String:spec.title.c_str()])
    window_.title = title;

  view_ = [[ScxView alloc] initWithFrame:content];
  view_.wantsLayer = YES;
  delegate_ = [[ScxWindowDelegate alloc] init];
  window_.contentView = view_;
  window_.delegate = delegate_;

  events_.reset(geometry());
  delegate_.onCloseRequest = ^{
    events_.push_close_request();
  };
  view_.onGeometryChange = ^{
    events_.note_geometry(geometry());
  };

  [window_ center];
  [window_ makeKeyAndOrderFront:nil];
  [NSApp activate];
}

std::expected<std::unique_ptr<CocoaWindow>, std::string> CocoaWindow::create(
    const WindowSpec& spec) {
  start_application();
  std::unique_ptr<CocoaWindow> window(new CocoaWindow());

  window->attach(spec);

  if (window->window_ == nil || window->view_.layer == nil) {
    return std::unexpected("cannot create an NSWindow with a Metal layer");
  }

  return window;
}

NativeHandle CocoaWindow::native_handle() const {
  // SAFETY: the NSView is an opaque handle to NativeHandle's users; this window keeps it alive.
  return {
      .kind = NativeHandle::Kind::kCocoaView,
      .window = (__bridge NativeWindow*)view_,
      .instance = nullptr,
  };
}

void CocoaWindow::request_close() {
  if (window_ == nil) return;
  // Callbacks capture this object; drop them before the window can call back into a dead one.
  view_.onGeometryChange = nil;
  delegate_.onCloseRequest = nil;
  window_.delegate = nil;
  [window_ close];
  window_ = nil;
  view_ = nil;
  delegate_ = nil;
}

std::vector<Event> CocoaWindow::poll_events() {
  @autoreleasepool {
    for (;;) {
      NSEvent* const event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                                untilDate:[NSDate distantPast]
                                                   inMode:NSDefaultRunLoopMode
                                                  dequeue:YES];

      if (event == nil) break;
      [NSApp sendEvent:event];
    }

    [NSApp updateWindows];
  }

  return events_.take();
}

}  // namespace

std::expected<std::unique_ptr<Window>, std::string> create_window(const WindowSpec& spec) {
  auto window = CocoaWindow::create(spec);

  if (!window) return std::unexpected(window.error());

  return std::unique_ptr<Window>(std::move(*window));
}

}  // namespace scx::platform
