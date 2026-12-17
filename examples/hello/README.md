# hello

Rune's `examples/hello` (commit 9370c30d) on `scx::run` (D-57; it replaces `examples/rune-hello`): a column with a title and a switch, drawn by scx's tree, Yoga layout, painter and Dawn renderer. The whole app is `main.cc`: a `State { bool on; }`, a `view` and two scenes, `off` and `on`. It exists to compare scx with Rune on the same scene (D-38): pixels, layout and the benchmark metrics.

```
scx-hello [--scene off|on] [--size WxH] [--scale S] [--snap out.png] [--tree out.json] [--list-scenes]
          [--frames N] [--exit-after-ms N] [--log-frames] [--window-snap out.png] [--show early|late]
          [--font-dir DIR] [--title TEXT]
```

The flags, exit codes and the failure list are in [engine/scx/README.md](../../engine/scx/README.md). `SCX_GPU_BACKEND=d3d11|d3d12` picks the Dawn backend (Direct3D 11 by default on Windows, D-41); `SCX_GPU_ADAPTER=warp` picks WARP on that backend. `SCX_TRACE_STARTUP=1` prints one JSON line of startup marks to stderr (`bun run bench:startup`).

Since M4 the switch is interactive, as in Rune: a press (down and up on the switch, or on the knob inside it) flips the state, the label reads "Lights on" or "Lights off", and the knob jumps 16 points (the `.motion()` token is stored and ignored, D-57 Q1). A scene is still the state before the view runs. `tools/e2e/hello-script.test.ts` runs `--script tools/e2e/fixtures/hello-script/tap.json` and checks the tap against `--scene on`; the windowed path is in `tools/e2e/pointer-window.test.ts`.

## The Solid twin (`scx-hello-solid`)

`app.tsx` is the same app in Solid 2, written with `View`, `Text` and `Pressable` from `@scx/primitives` and the values of `@scx/tokens` (Phase 2 M4, P2). It has no `scxApp`: `--scene on` reaches it as `scxLaunch.on`, and the switch flips through its own `onPress`, the one event path (D-57). `solid_main.cc` is one `scx::run(JsAppSpec{...})`; the bundle is built by CMake (`cmake/SolidApp.cmake`) into `build/<preset>/bundles/hello-solid.js`. It takes the runner's flags plus `--bundle JS`. It replaces `examples/rune-hello-solid`.

`tools/e2e/hello-solid.test.ts` holds it to this executable: the `--tree` dumps are equal with ids stripped, and the `--snap` PNGs are byte-equal at 1x and 2x on the hardware adapter and on WARP, for both scenes. Phase 1's `tap.json` runs against it unchanged and flips the switch with no `scxApp`; the tap writes prop and text ops only, no more than this reconciler does. It is also the benchmark subject for the V8 cost (`tools/bench/README.md`); its start-up marks add `v8_init_start` to `js_app_ready`.

## The scene, and where each number comes from

Full-size centred column, gap 16, background `bg`. A title (13 pt, weight 600, line height 16.25) reads "Lights off" or "Lights on". The switch is 38x22 with radius 11, filled `control_off` when off and `accent(0, true)` when on. The knob is 18x18 with radius 9, absolute at (2, 2) when off and (18, 2) when on. Colors, the title style and the accent are `scx::tok` (`schema/tokens.json`, generated into `engine/core/include/scx/core/tokens.h`), Rune's resolved sRGB values with the `tok.rs` line of each in the generated header.

The windowed size is 420x400 points, not the AppSpec's 320x200: winit clamps the inner size up to Rune's `DEFAULT_MIN_SIZE = (420, 400)` (`crates/rune/src/window/spec/options.rs:8`, applied at `:150` and `:179`). `--snap` renders at 320x200, as Rune's `--snap` does.

The title uses `Inter-SemiBold.ttf` from `assets/fonts`, byte-identical to Rune's `crates/rune/assets/Inter-SemiBold.ttf` (SHA-256 `78A843FADE9D4612A5567302FB595B56976EB5FCEBF4FEA5A5912D638BAFCDE3`); Inter-Regular is identical too.

## Draw on demand

The window blocks until something changes: see `engine/platform/README.md`. The tree changes through the op writer and `Document::apply`, whose change listener invalidates the window.

## Compared with Rune (E2E `tools/e2e/hello.test.ts`)

Rune's captures are in `tools/e2e/fixtures/rune-hello/hello-{default,on}-x{1,2}.png` with a `.tree.json` each. The test checks sizes, colors at fixed points, the switch and knob rectangles, the label's bounding box, and prints the per-pixel difference. The text is not pixel-identical: Rune rasterizes glyphs with skrifa and zeno, scx with FreeType (`FT_LOAD_NO_HINTING`). Rune's glyphs measure about one pixel taller at 13 px (its label bounding box starts 2 px higher at 1x, 1 px at 2x); I did not find out why, so that is a measured difference, not an explained one.

The same test holds the headless contract of M1: ten snapshots per adapter with one SHA-256, the tree dump against `schema/generated/tree-dump.schema.json`, `--list-scenes`, and every failure in the runner's list. Its artifact is `artifacts/e2e/hello/`.
