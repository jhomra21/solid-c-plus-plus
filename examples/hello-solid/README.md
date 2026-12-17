# hello-solid

`examples/cards` (the scene of M2's hello-tree) written in Solid 2 (`app.tsx`), bundled to one script and run on V8 in a native executable. The scene, keys, sizes and colors are the same, so the two trees compare node for node. The badge is reactive: `scxApp.update()` raises a signal, its label goes from NEW to x1 and its fill from red to purple.

```
scx-hello-solid [--snap PNG] [--tree JSON] [--after-snap PNG] [--after-tree JSON]
                [--size WxH] [--scale S] [--bundle JS] [--op-words N]
                [--frames N] [--update-after-frames N]
                [--cull on|off] [--atlas-side PX] [--bold-font]
```

`--cull off` paints every node (the equality check for per-node culling, D-46), `--atlas-side` makes the glyph atlas small enough to force a reset, and `--bold-font` loads weight 600 next to 400. A headless run prints one `{"type":"paint",...}` line per captured frame with the visited, culled and emitted counts and the text cache counters; `tools/e2e/text-cache.test.ts` reads it.

With `--after-snap` or `--after-tree` the host draws a first frame, calls `scxApp.update()` (no timer, no input), and draws a second one. Without `--snap`/`--tree` it opens a window. The executable is one `scx::run(JsAppSpec{...})` in `main.cc` (engine/scx, M2); `--font` is gone (the font is Inter Regular from the font directory). The bundle is built by CMake into `build/<preset>/bundles/hello-solid.js`.

The tree dump equals cards' once node ids are removed: the C++ builder inserts a node after making its children, Solid makes the element first, so the same 18 nodes get ids in another order. The PNGs are byte-identical. JS failures are printed as JSON lines on stderr and make the exit status 1; the tree stays at the last good batch.

E2E: `tools/e2e/hello-solid.test.ts`, artifacts in `artifacts/e2e/hello-solid/`.
