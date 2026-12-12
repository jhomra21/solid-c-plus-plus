# rune-hello

A port of Rune's `examples/hello` (commit 9370c30d): a column with a title and a switch, drawn by scx's tree, Yoga layout, painter and Dawn renderer. It exists to compare scx with Rune on the same scene (D-38): pixels, layout and the benchmark metrics.

```
scx-rune-hello [--scene off|on] [--size WxH] [--scale S]
               [--snap out.png] [--tree out.json]      offscreen, no window
               [--frames N] [--exit-after-ms N] [--toggle-after-ms N] [--log-frames]
               [--window-snap out.png] [--show early|late]
               [--font-dir DIR] [--title TEXT]
```

`SCX_GPU_BACKEND=d3d11|d3d12` picks the Dawn backend (Direct3D 11 by default on Windows, D-41); `SCX_GPU_ADAPTER=warp` picks WARP on that backend.

Launch (D-41): the GPU is set up on a worker thread (`gpu::RendererStart`) while the window is created and the font is loaded. The window is created cloaked and appears only after the first frame has been presented, so there is no white window and no fade-in (`--show early` opens it at creation instead, for comparison: it shows a white window for about 130 ms). `SCX_TRACE_STARTUP=1` prints one JSON line of startup marks to stderr (`bun run bench:startup`); `--window-snap out.png` writes the first presented frame and exits; `SCX_GPU_STARTUP=sync`, `SCX_SHADER_CACHE=off` and `SCX_GPU_ENUMERATE=1` turn the worker, the shader cache and the LUID adapter choice off, to measure each. See `engine/gpu/README.md`.

## The scene, and where each number comes from

Full-size centred column, gap 16, background `bg`. A title (13 pt, weight 600, line height 16.25) reads "Lights off" or "Lights on". The switch is 38x22 with radius 11, filled `control_off` when off and `accent(0, true)` when on. The knob is 18x18 with radius 9, absolute at (2, 2) when off and (18, 2) when on. Colors are Rune's resolved sRGB values, with the `tok.rs` line of each in `scene.cc`.

The windowed size is 420x400 points, not the AppSpec's 320x200: winit clamps the inner size up to Rune's `DEFAULT_MIN_SIZE = (420, 400)` (`crates/rune/src/window/spec/options.rs:8`, applied at `:150` and `:179`). `--snap` renders at 320x200, as Rune's `--snap` does.

The title uses `Inter-SemiBold.ttf` from `assets/fonts`, byte-identical to Rune's `crates/rune/assets/Inter-SemiBold.ttf` (SHA-256 `78A843FADE9D4612A5567302FB595B56976EB5FCEBF4FEA5A5912D638BAFCDE3`); Inter-Regular is identical too.

## Draw on demand

The window blocks until something changes: see `engine/platform/README.md`. The tree changes through the op writer and `Document::apply`, whose change listener invalidates the window. `--toggle-after-ms` flips the switch that way, so the tests exercise the real path.

## Compared with Rune (E2E `tools/e2e/rune-hello.test.ts`)

Rune's captures are in `artifacts/bench/rune/hello-{default,on}-x{1,2}.png` with a `.tree.json` each. The test checks sizes, colors at fixed points, the switch and knob rectangles, the label's bounding box, and prints the per-pixel difference. The text is not pixel-identical: Rune rasterizes glyphs with skrifa and zeno, scx with FreeType (`FT_LOAD_NO_HINTING`). Rune's glyphs measure about one pixel taller at 13 px (its label bounding box starts 2 px higher at 1x, 1 px at 2x); I did not find out why, so that is a measured difference, not an explained one.
