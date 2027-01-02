#import <AppKit/AppKit.h>
#include <unistd.h>

#include <exception>
#include <filesystem>
#include <format>
#include <fstream>
#include <iostream>

/**
 * The program that the tests open, inside a bundle they make. It writes its arguments to
 * opened-<process id>.txt beside its own file, and ends. A file named `window` there makes it show
 * a window until it is closed, for E5. A file named `give` with a process id then makes it give the
 * front to that process, which macOS lets only the app in front do.
 */
namespace {

void give_front(const std::filesystem::path& request) {
  pid_t process = 0;

  if (!(std::ifstream(request) >> process)) return;
  std::filesystem::remove(request);
  NSRunningApplication* const other =
      [NSRunningApplication runningApplicationWithProcessIdentifier:process];

  if (other == nil) return;
  [NSApp yieldActivationToApplication:other];
  [other activateFromApplication:NSRunningApplication.currentApplication
                         options:NSApplicationActivateAllWindows];
}

}  // namespace

namespace {

void run() {
  @autoreleasepool {
    const std::filesystem::path folder =
        std::filesystem::path(NSBundle.mainBundle.executablePath.fileSystemRepresentation)
            .parent_path();

    {
      std::ofstream report(folder / std::format("opened-{}.txt", getpid()));

      report << "arguments=";

      NSArray<NSString*>* const arguments = NSProcessInfo.processInfo.arguments;

      for (NSUInteger at = 1; at < arguments.count; ++at) report << arguments[at].UTF8String << " ";
      report << "\n";
    }

    if (!std::filesystem::exists(folder / "window")) return;
    NSApplication* const app = NSApplication.sharedApplication;

    app.activationPolicy = NSApplicationActivationPolicyRegular;
    NSWindow* const window =
        [[NSWindow alloc] initWithContentRect:NSMakeRect(80, 80, 320, 200)
                                    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                      backing:NSBackingStoreBuffered
                                        defer:NO];

    window.releasedWhenClosed = NO;
    [window makeKeyAndOrderFront:nil];
    [NSTimer scheduledTimerWithTimeInterval:0.05
                                    repeats:YES
                                      block:^(NSTimer* /*timer*/) {
                                        give_front(folder / "give");
                                      }];
    [app run];
  }
}

}  // namespace

int main() {
  try {
    run();

    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';

    return 1;
  }
}
