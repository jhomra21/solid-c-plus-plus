# cards

The scene of M2's `hello-tree` on `scx::run`: a header bar, a row of three cards with different fills and radii, and a badge laid over the first card (`main.cc`). It is the C++ twin of `examples/hello-solid`: the keys, sizes and colors are the same, so the two trees compare node for node.

```
scx-cards --snap out.png [--tree tree.json] [--size 640x400] [--scale 2]   offscreen, no window
scx-cards [--window-snap out.png] [--frames N]                             a window
scx-cards --op-words 64 --tree tree.json                                    a 64 word op buffer: the writer flushes chunks, and the tree must not change
```

The flags are the ones of every `scx::run` app (engine/scx/README.md). `tools/e2e/cards.test.ts` checks the layout against rects worked out by hand, probes the picture, and runs it on the hardware adapter and on WARP at scale 1 and 2.
