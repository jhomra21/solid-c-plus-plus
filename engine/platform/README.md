# scx-platform

The window interface. No OS types appear in these headers. A platform library (`scx-win` on Windows, `scx-mac` on macOS) implements `create_window`.

- `window.h`: `WindowSpec` (title, logical size), `WindowMetrics` (logical size, scale, device pixels), `Event` / `EventKind` (`kCloseRequested`, `kResized`), `NativeHandle` (opaque window and instance pointers for the GPU), abstract `Window` (`metrics`, `native_handle`, `is_open`, `request_close`, `poll_events`), `create_window(spec)`.
- `run_loop.h`: `FrameHandler` (`on_event`, `on_frame`) and `run(window, handler)`: events, then one frame, until the window closes. Everything runs on the calling thread. Presenting (vsync) paces the loop.

A close request is only a request: the handler calls `Window::request_close()` when it is ready.
