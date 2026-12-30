# scx-mac

The Cocoa implementation of `scx-platform`. It has no public headers; link `scx::native_platform` (an interface target that points at the right implementation) to get `create_window`. macOS 26 or newer for now, Apple Silicon (D-05, D-32). The CMake target exists on macOS only.

- `NSWindow` with an `NSView` (`ScxView`) whose backing layer is a `CAMetalLayer`: BGRA8Unorm, opaque, color space tagged sRGB so the 8-bit values we write are shown as written (D-31). Dawn configures the drawable size.
- `metrics().scale` is `NSWindow.backingScaleFactor` (2.0 on a Retina display). Logical size is the view's bounds; device pixels are the rounded product.
- `kResized` is queued from `setFrameSize:` and `viewDidChangeBackingProperties` (moving between displays), and only when the device size or scale actually changed.
- `windowShouldClose:` queues `kCloseRequested` and returns NO. The window closes when the app calls `request_close()`, as on Windows.
- AppKit can call the delegate and view from a notification while `wait_events()` blocks, which does not end the wait. So a push into the event queue during a wait posts the `wake()` marker, and a wait that starts with queued events does not sleep (`engine/platform/README.md`, failures 8 to 11).
- `poll_events()` drains `NSApp` without blocking. The process becomes a regular foreground app (`NSApplicationActivationPolicyRegular`) the first time a window is created.
- `native_handle()` returns the `NSView` as `NativeHandle::Kind::kCocoaView`. `scx-gpu` reads its layer.

## Layout

| File | What it holds |
| --- | --- |
| `src/cocoa_window.mm` | Cocoa glue only: the view, the delegate, the window, the event pump. Built with `-fobjc-arc`. |
| `src/window_state.h/.cc` | Plain C++: `make_metrics` (rounding, bad scale and size handling) and `EventQueue` (resize de-duplication, close requests). These are linted by anti-slop-cpp; the `.mm` file is not. |

`wake-lab/main.mm` builds `scx-wake-lab`, which runs a hidden window on the real run loop and fires each callback during and between waits; `tools/e2e/wake.test.ts` reads its report.

Objective-C types, `__bridge` casts and `.mm` files stay inside this library. Only `-fobjc-arc` on `OBJCXX` sources is set; the `.cc` file never sees ARC.

## Failure modes, and what covers them

| Failure | Handling |
| --- | --- |
| No Metal device | Reported by `scx-gpu` (see its README); the window itself does not need one. |
| Layer size differs from the drawable size | Both come from one `make_metrics` result. The renderer reconfigures the surface on every `kResized`, and Dawn sets `drawableSize`. |
| Retina scale wrong | The scale is read from the window on every call, never cached. `viewDidChangeBackingProperties` updates `contentsScale` and queues an event. The e2e test derives the expected size from the scale the app reports. |
| Resize during present | Resize events are applied between frames, never inside one. While the user drags a window edge, AppKit runs its own tracking loop inside `sendEvent:`, so frames pause and the last frame is stretched until the drag ends. Fixing that needs a display-link driven frame, planned with the render thread (D-23). |
| Window closed while rendering | `request_close()` clears every callback before it closes the window. `scx-gpu`'s surface keeps the layer alive, so a late present goes to a dead layer without crashing. The run loop does not draw once `is_open()` is false. |
| Color-space mismatch on the layer | The layer is sRGB BGRA8Unorm. Screenshots read back the texture, so they cannot show how the display interprets the layer; that tag is verified by reading the code only. |
| Not a GUI session (plain ssh) | Window creation fails and the app exits non-zero. Not tested. |

## Not done yet

No input events, IME, menus (so no Cmd+Q) or dialogs. Those arrive in later phases.
