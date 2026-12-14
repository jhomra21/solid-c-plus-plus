# scx-platform

The window interface. No OS types appear in these headers. A platform library (`scx-win` on Windows, `scx-mac` on macOS) implements `create_window`.

- `window.h`: `WindowSpec` (title, logical size, `visible`), `WindowMetrics` (logical size, scale, device pixels), `Event` / `EventKind` (`kCloseRequested`, `kResized`, `kExposed`), `NativeHandle` (opaque window and instance pointers for the GPU), abstract `Window` (`metrics`, `native_handle`, `show`, `is_open`, `request_close`, `poll_events`, `wait_events`, `invalidate`, `take_invalidation`), `create_window(spec)`.
- `run_loop.h`: `FrameHandler` (`on_event`, `on_frame`, optional `deadline` and `on_deadline`) and `run(window, handler)`. Everything runs on the calling thread.

`visible = false` creates the window hidden; `show()` makes it appear (D-41). On Windows the hidden window is shown *cloaked* (`DWMWA_CLOAK`), which is on the desktop but invisible, so the slow part of showing a window runs while the GPU starts; `show()` uncloaks it with the OS fade-in turned off for that one show. Without this a window is white until its first present, and a window shown after its first frame fades in over about 110 ms: both measured here, and the first fails the no-white-flash rule. macOS orders the window front in `show()` (not run here).

A close request is only a request: the handler calls `Window::request_close()` when it is ready.

## Draw on demand

The loop draws a frame only when something asked for one, and otherwise blocks in the operating system (Win32: `MsgWaitForMultipleObjectsEx`; Cocoa: `nextEventMatchingMask:untilDate:`), so an idle window uses no CPU and presents nothing. A frame is asked for by: the first turn, a resize, an expose (`WM_PAINT`, display change, restore from minimized, occlusion change), or `Window::invalidate()`, which the app calls when its tree changed (`Document::set_change_listener`) and after each frame of a `--frames N` run. The first frame is drawn before the first look at the OS queue: on the Mac the first `nextEventMatchingMask` call takes 30 to 40 ms (AppKit starting event delivery, in every placement tried: right after `finishLaunching`, after the window is built, or in the loop) and a first frame needs none of it. Events that arrive meanwhile are handled on the next turn.

Ways this can fail, written before the code:

1. **A missed invalidation**: the window stays stale. Every source above feeds the same flag; the first turn invalidates; the E2E test `rune-hello-solid draws on demand` toggles the tree and checks that a frame follows.
2. **A frame never drawn after a tree change**: the change listener fires from `Document::apply` for any batch with more ops than commits; the same test checks the last drawn frame shows the new state.
3. **An invalidation storm** (a busy loop): the flag is cleared before the frame, each wake draws at most one frame, `WM_PAINT` is validated so Windows does not resend it, and a handler that invalidates from `on_frame` is a frame limiter by design (`--frames N`) and nothing else. The idle test counts frames over 1.5 s.
4. **`WM_PAINT` not validated**: Windows would resend it forever. `BeginPaint`/`EndPaint` run on every `WM_PAINT`.
5. **`--frames N` hangs**: the handler invalidates after each frame and closes after the N-th; the test runs `--frames 5` and expects exit 0 and exactly 5 frames.
6. **A stray wake** (`WM_APP` posted by `invalidate()` from another thread) is consumed and ignored by the window procedure; it only ends the wait.
7. **A minimized window** (zero size): the renderer pauses on a zero size and the restore sends `kResized`/`kExposed`, which draws again. Not covered by an automated test yet: there is no window-control harness, so a resize, a minimize and a restore are checked by hand only.

The macOS loop mirrors the Win32 one and has not been built or run here.

## Pointer press and release (Phase 1 M4, D-57 Q3)

`EventKind::kPointerDown`, `kPointerUp` and `kPointerCancel` carry the primary button's position in logical points (`Event::x`, `y`). The run loop does not turn them into frames: the app decides. Win32 handles `WM_LBUTTONDOWN` (and takes mouse capture so the release arrives even outside the window), `WM_LBUTTONUP` and `WM_CAPTURECHANGED` (a cancel when the window loses the mouse while it is down). Cocoa handles `mouseDown` and `mouseUp` on the view, converts the point to the view's top-left origin, and a `mouseUp` that never comes (the window resigns while pressed) is a cancel through `resignKey`. Hover, move, other buttons, touch and the wheel are later phases.

Ways it can fail, written before the code:

1. **Coordinates in device pixels.** Win32 gives client pixels, which are divided by the window's scale; the E2E test posts a click at the centre of the switch (from `--tree`) at the DPI the run reports and checks the press flipped the label.
2. **A release outside the window is lost**, so a press never ends. Capture on down, release on up.
3. **Capture lost while down** (Alt+Tab) leaves a press open. `kPointerCancel` clears it.
4. **A pointer event on a hidden or closing window** is queued after close. Events are queued only while the handle is live.
5. **Cocoa's flipped coordinates**: AppKit's origin is bottom left. The point is converted with the view's bounds height. This is not compiled or run on Windows.
