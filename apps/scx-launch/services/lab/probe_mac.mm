#import <AppKit/AppKit.h>
#include <unistd.h>

#include <filesystem>
#include <format>
#include <fstream>

/**
 * The program that the tests open, inside a bundle they make. It writes its arguments to
 * opened-<process id>.txt beside its own file, and ends. A file named `window` there makes it show
 * a window until it is closed, for E5.
 */
int main(int argc, char** argv) {
  @autoreleasepool {
    const std::filesystem::path folder =
        std::filesystem::path(NSBundle.mainBundle.executablePath.fileSystemRepresentation)
            .parent_path();

    {
      std::ofstream report(folder / std::format("opened-{}.txt", getpid()));

      report << "arguments=";

      for (int at = 1; at < argc; ++at) report << argv[at] << " ";
      report << "\n";
    }

    if (!std::filesystem::exists(folder / "window")) return 0;
    NSApplication* const app = NSApplication.sharedApplication;

    app.activationPolicy = NSApplicationActivationPolicyRegular;
    NSWindow* const window =
        [[NSWindow alloc] initWithContentRect:NSMakeRect(80, 80, 320, 200)
                                    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                      backing:NSBackingStoreBuffered
                                        defer:NO];

    window.releasedWhenClosed = NO;
    [window makeKeyAndOrderFront:nil];
    [app run];
  }

  return 0;
}
