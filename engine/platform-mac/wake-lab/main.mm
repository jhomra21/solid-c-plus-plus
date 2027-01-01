#import <AppKit/AppKit.h>
#include <dispatch/dispatch.h>

#include <exception>
#include <iostream>
#include <string_view>

#include "../../platform/wake-lab/lab.h"

// Fires each AppKit callback that queues an event without any NSEvent: from a main-queue block
// while the loop sleeps, and between two waits (../../platform/wake-lab/lab.h).

namespace {

constexpr int64_t kFireAfterMs = 100;

void call_back(NSWindow* window, std::string_view name) {
  NSNotificationCenter* const center = [NSNotificationCenter defaultCenter];

  if (name == scx::wake_lab::kRestore) {
    [center postNotificationName:NSWindowDidDeminiaturizeNotification object:window];
  } else if (name == scx::wake_lab::kResignKey) {
    [center postNotificationName:NSWindowDidResignKeyNotification object:window];
  } else {
    const NSSize size = window.contentView.frame.size;

    [window setContentSize:NSMakeSize(size.width > 300 ? 280 : 320, size.height)];
  }
}

scx::wake_lab::Platform callbacks_of(const scx::platform::Window& window) {
  // SAFETY: on macOS the handle is the window's NSView, which the window keeps alive.
  NSView* const view = (__bridge NSView*)window.native_handle().window;
  NSWindow* const native = view.window;

  return {
      .call_back = [native](std::string_view name) { call_back(native, name); },
      .call_back_in_wait =
          [native](std::string_view name) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kFireAfterMs * NSEC_PER_MSEC),
                           dispatch_get_main_queue(), ^{
                             call_back(native, name);
                           });
          },
  };
}

}  // namespace

int main() {
  try {
    return scx::wake_lab::run(callbacks_of);
  } catch (const std::exception& error) {
    std::cerr << "scx-wake-lab: " << error.what() << '\n';

    return 1;
  }
}
