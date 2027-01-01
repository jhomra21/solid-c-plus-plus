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
// Called with the position in points from the view's top left.
@property(nonatomic, copy) void (^onPointer)(int kind, double x, double y);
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

// The first click on an inactive window is a click, not only an activation.
- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  return YES;
}

// Pointer kinds: 0 down, 1 up, 2 cancel. AppKit's origin is the bottom left, and ours the top left.
- (void)reportPointer:(int)kind event:(NSEvent*)event {
  if (self.onPointer == nil) return;
  const NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];

  self.onPointer(kind, point.x, self.bounds.size.height - point.y);
}

- (void)mouseDown:(NSEvent*)event {
  [self reportPointer:0 event:event];
}

// AppKit sends the up to the view that got the down, even after the mouse has left it.
- (void)mouseUp:(NSEvent*)event {
  [self reportPointer:1 event:event];
}

- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];

  if (self.onGeometryChange != nil) self.onGeometryChange();
}

@end

@interface ScxWindowDelegate : NSObject <NSWindowDelegate>
@property(nonatomic, copy) void (^onCloseRequest)();
@property(nonatomic, copy) void (^onExpose)();
// The window stopped being key: a press that is open will not get its mouseUp.
@property(nonatomic, copy) void (^onResignKey)();
@end

@implementation ScxWindowDelegate

// The window stays open until the app calls request_close(), as on Windows.
- (BOOL)windowShouldClose:(NSWindow*)sender {
  if (self.onCloseRequest != nil) self.onCloseRequest();

  return NO;
}

// A window that was hidden or minimized has stale pixels; the loop sleeps until it is told.
- (void)windowDidChangeOcclusionState:(NSNotification*)notification {
  NSWindow* const window = notification.object;

  if ((window.occlusionState & NSWindowOcclusionStateVisible) != 0 && self.onExpose != nil) {
    self.onExpose();
  }
}

- (void)windowDidResignKey:(NSNotification*)notification {
  if (self.onResignKey != nil) self.onResignKey();
}

- (void)windowDidDeminiaturize:(NSNotification*)notification {
  if (self.onExpose != nil) self.onExpose();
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
  void show() override;
  bool is_open() const override { return window_ != nil; }
  void request_close() override;
  std::vector<Event> poll_events() override;
  std::vector<Event> wait_events(std::optional<std::chrono::milliseconds> timeout) override;
  void wake() override;

 private:
  CocoaWindow() = default;

  WindowGeometry geometry() const;
  void attach(const WindowSpec& spec);

  NSWindow* window_ = nil;
  ScxView* view_ = nil;
  ScxWindowDelegate* delegate_ = nil;
  EventQueue events_;
  // True while wait_events blocks in the OS wait.
  bool waiting_ = false;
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
  // AppKit also calls back from notifications, which do not end the OS wait by themselves.
  events_.set_listener([this] {
    if (waiting_) wake();
  });
  delegate_.onCloseRequest = ^{
    events_.push_close_request();
  };
  delegate_.onExpose = ^{
    events_.push_exposed();
  };
  delegate_.onResignKey = ^{
    events_.push_pointer(EventKind::kPointerCancel, 0, 0);
  };
  view_.onGeometryChange = ^{
    events_.note_geometry(geometry());
  };
  view_.onPointer = ^(int kind, double x, double y) {
    constexpr EventKind kKinds[] = {
        EventKind::kPointerDown,
        EventKind::kPointerUp,
        EventKind::kPointerCancel,
    };

    events_.push_pointer(kKinds[kind], x, y);
  };

  [window_ center];

  if (spec.visible) show();
}

void CocoaWindow::show() {
  if (window_ == nil || window_.visible) return;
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
  view_.onPointer = nil;
  delegate_.onCloseRequest = nil;
  delegate_.onExpose = nil;
  delegate_.onResignKey = nil;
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

std::vector<Event> CocoaWindow::wait_events(std::optional<std::chrono::milliseconds> timeout) {
  // Queued since the last take, inside show() or a frame: there is nothing to sleep for.
  if (!events_.empty()) return poll_events();

  @autoreleasepool {
    NSDate* const until =
        timeout
            ? [NSDate dateWithTimeIntervalSinceNow:static_cast<double>(timeout->count()) / 1000.0]
            : [NSDate distantFuture];

    // Blocks in the run loop, using no CPU, until an event, wake() or the timeout.
    waiting_ = true;
    NSEvent* const event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                              untilDate:until
                                                 inMode:NSDefaultRunLoopMode
                                                dequeue:YES];
    waiting_ = false;

    if (event != nil) [NSApp sendEvent:event];
  }

  return poll_events();
}

void CocoaWindow::wake() {
  // Another thread has no pool of its own, and the event is autoreleased.
  @autoreleasepool {
    // postEvent: may be called from any thread. The event has no target and is dropped by
    // sendEvent.
    NSEvent* const marker = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                               location:NSZeroPoint
                                          modifierFlags:0
                                              timestamp:0
                                           windowNumber:0
                                                context:nil
                                                subtype:0
                                                  data1:0
                                                  data2:0];

    // otherEventWithType: is declared nullable; without an event there is nothing to wake with.
    if (marker == nil) return;
    [NSApp postEvent:marker atStart:NO];
  }
}

}  // namespace

std::expected<std::unique_ptr<Window>, std::string> create_window(const WindowSpec& spec) {
  auto window = CocoaWindow::create(spec);

  if (!window) return std::unexpected(window.error());

  return std::unique_ptr<Window>(std::move(*window));
}

}  // namespace scx::platform
