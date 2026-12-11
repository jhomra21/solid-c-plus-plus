# hello-tree

The M2 scene, built with the C++ builder (`scene.cc`): a column with a header bar, a row of three cards (different fills and radii, each with a label) and an absolutely positioned badge laid over the first card.

```
scx-hello-tree --snap out.png [--tree tree.json] [--size 640x400] [--scale 2]   offscreen, no window
scx-hello-tree --tree tree.json                                                  tree dump only (still renders offscreen)
scx-hello-tree [--frames N]                                                      a window, same document and frame renderer
```

`--size` is the logical size in points (default 640x400); the PNG is that times `--scale`. `--tree` writes layout rects in logical points, so it is the same at every scale. `--op-words N` makes the op buffer N words long, which forces the writer to flush chunks while it builds the scene; the result must not change. `SCX_GPU_ADAPTER=warp` selects the software adapter on Windows. Exit code 0 means no refusal and no GPU error.

`tools/e2e/hello-tree.test.ts` runs it on the hardware adapter and on WARP at scale 1 and 2 and writes `artifacts/e2e/hello-tree/`.
