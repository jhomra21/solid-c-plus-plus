# rune-hello-solid

`examples/rune-hello` (Rune's hello) written in Solid 2 (`app.tsx`) on V8. Same flags as the C++ twin (`--scene off|on`, `--snap`, `--tree`, `--size`, `--scale`, `--frames`, `--exit-after-ms`, `--toggle-after-ms`, `--log-frames`, `--window-snap`, `--show`) plus `--bundle JS`, `--after-snap PNG` and `--after-tree JSON`. `--scene` reaches the app as `scxLaunch.on`; `--toggle-after-ms` and `--after-*` call `scxApp.toggle()` from the host between frames.

It is the benchmark subject for the V8 cost (`tools/bench/README.md`): the same window, the same first frame, JS in front of the same engine.

Start-up marks (`SCX_TRACE_STARTUP=1`) add `v8_init_start`, `v8_init_done`, `v8_isolate_created`, `v8_context_created`, `js_bundle_read`, `js_bundle_eval_start`, `js_bundle_eval_done` and `js_app_ready`.

E2E: `tools/e2e/rune-hello-solid.test.ts`, artifacts in `artifacts/e2e/rune-hello-solid/`.
