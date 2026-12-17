# cards

The scene of M2's `hello-tree` on `scx::run`: a header bar, a row of three cards with different fills and radii, and a badge laid over the first card (`main.cc`). Its Solid twin is `app.tsx` here (`scx-cards-solid`): the keys, sizes and colors are the same, so the two trees compare node for node.

```
scx-cards --snap out.png [--tree tree.json] [--size 640x400] [--scale 2]   offscreen, no window
scx-cards [--window-snap out.png] [--frames N]                             a window
scx-cards --op-words 64 --tree tree.json                                    a 64 word op buffer: the writer flushes chunks, and the tree must not change
```

The flags are the ones of every `scx::run` app (engine/scx/README.md). `tools/e2e/cards.test.ts` checks the layout against rects worked out by hand, probes the picture, and runs it on the hardware adapter and on WARP at scale 1 and 2.

## The Solid twin (`scx-cards-solid`)

`app.tsx` is the same scene written in Solid 2, bundled to one script and run on V8 in a native executable (it was `examples/hello-solid` before Phase 2 M4). The badge is reactive: `scxApp.update()` raises a signal, its label goes from NEW to x1 and its fill from red to purple.

```
scx-cards-solid [--snap PNG] [--tree JSON] [--after-snap PNG] [--after-tree JSON]
                [--size WxH] [--scale S] [--bundle JS] [--op-words N]
                [--frames N] [--update-after-frames N]
                [--cull on|off] [--atlas-side PX] [--bold-font]
```

`--cull off` paints every node (the equality check for per-node culling, D-46), `--atlas-side` makes the glyph atlas small enough to force a reset, and `--bold-font` loads weight 600 next to 400. A headless run prints one `{"type":"paint",...}` line per captured frame with the visited, culled and emitted counts and the text cache counters; `tools/e2e/text-cache.test.ts` reads it.

With `--after-snap` or `--after-tree` the host draws a first frame, calls `scxApp.update()` (no timer, no input), and draws a second one. Without `--snap`/`--tree` it opens a window. The executable is one `scx::run(JsAppSpec{...})` in `solid_main.cc`; the bundle is built by CMake into `build/<preset>/bundles/cards-solid.js`.

The tree dump equals the C++ scene's once node ids are removed: the C++ builder inserts a node after making its children, Solid makes the element first, so the same 18 nodes get ids in another order. The PNGs are byte-identical. JS failures are printed as JSON lines on stderr and make the exit status 1; the tree stays at the last good batch.

E2E: `tools/e2e/cards-solid.test.ts`, artifacts in `artifacts/e2e/cards-solid/`.
