# scx-js-app

What `hello-solid` and `rune-hello-solid` share: `JsApp` is a V8 runtime, a Document and a `Session` with the window and the font left to the caller (two callbacks: `set_frame_requester`, `set_layout_sync`).

- `load()` reads the bundle and evaluates it. `call("scxApp.update")` calls a global by dotted path, then does the frame order. `pump()` is the same without a call.
- Every problem JS causes is printed to stderr as one JSON line and counted in `error_count()`; the tree stays what the last good batch made it.
- The host passes launch options as the `scxLaunch` global (`AppOptions::launch`).
- `SCX_TRACE_STARTUP` marks: `js_bundle_read`, `js_bundle_eval_start`, `js_bundle_eval_done`.
