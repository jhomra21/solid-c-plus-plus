# scx-app

The generic JS app host (Phase 2 M2, D-61). `scx-app --bundle app.js` runs an app script made by `packages/solid/bundle.ts --app` in a window, or headless with `--snap`, `--tree`, `--hit`, `--script`, `--trace` and `--at`. It is `scx::run(JsAppSpec, ...)` with nothing but a name, a size, a background and the two Inter faces, so it takes every flag in [engine/scx/README.md](../scx/README.md). `scx dev` (M6) launches it with `--dev`.

It has no default script: without `--bundle` it exits 1 with `scx-app: this app has no script: give --bundle PATH`.
