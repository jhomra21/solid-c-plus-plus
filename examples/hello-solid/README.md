# hello-solid

`examples/hello-tree` written in Solid 2 (`app.tsx`), bundled to one script and run on V8 in a native executable. The scene, keys, sizes and colors are the same, so the two trees compare node for node. The badge is reactive: `scxApp.update()` raises a signal, its label goes from NEW to x1 and its fill from red to purple.

```
scx-hello-solid [--snap PNG] [--tree JSON] [--after-snap PNG] [--after-tree JSON]
                [--size WxH] [--scale S] [--font FILE] [--bundle JS] [--op-words N]
                [--frames N] [--update-after-frames N]
```

With `--after-snap` or `--after-tree` the host draws a first frame, calls `scxApp.update()` (no timer, no input), and draws a second one. Without `--snap`/`--tree` it opens a window. The bundle is built by CMake into `build/<preset>/bundles/hello-solid.js`.

The tree dump equals hello-tree's once node ids are removed: the C++ builder inserts a node after making its children, Solid makes the element first, so the same 18 nodes get ids in another order. The PNGs are byte-identical. JS failures are printed as JSON lines on stderr and make the exit status 1; the tree stays at the last good batch.

E2E: `tools/e2e/hello-solid.test.ts`, artifacts in `artifacts/e2e/hello-solid/`.
