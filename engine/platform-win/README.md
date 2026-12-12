# scx-win

The Win32 implementation of `scx-platform`. It has no public headers; link `scx::native_platform` (an interface target that points at the right implementation) to get `create_window`.

- Per-monitor DPI awareness v2. `metrics().scale` is DPI / 96.
- `WM_SIZE` becomes `EventKind::kResized`. `WM_DPICHANGED` rescales the outer window, which in turn sends a resize.
- A window created with `visible = false` is shown cloaked at creation and uncloaked by `show()`; see `engine/platform/README.md`. It links `dwmapi`.
- `WM_CLOSE` becomes `EventKind::kCloseRequested`; the window closes when the app calls `request_close()`.

Windows only. The CMake target is not defined on other platforms.
