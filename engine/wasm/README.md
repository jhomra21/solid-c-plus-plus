# scx-wasm: the engine in the browser

The same engine as the native examples (tree, decoder, Yoga layout, HarfBuzz and FreeType text, paint, the WebGPU renderer) built by
Emscripten, drawing to a `<canvas>` through the browser's WebGPU (D-09). The same Solid bundles run on it: the page installs the
five-function Host (`engine/wasm/web/wasm-host.ts`) over the module's memory, so `@scx/solid` is unchanged.

| Part | Where |
|---|---|
| C++ engine facade and the C functions JS calls | `engine/wasm/src/web_engine_wasm.cc`, `exports_wasm.cc` |
| Device and surface glue for the browser (the only wasm-only engine code) | `engine/gpu/src/device_wasm.cc`, `surface_wasm.cc` (D-33: `_wasm` files) |
| Host, page, stress driver (TypeScript) | `engine/wasm/web/` |
| Site build, static server, measurement | `tools/web/build.ts`, `serve.ts`, `measure.ts`, `browser.ts`, `node-run.ts` |
| E2E | `tools/e2e/wasm.test.ts` |

Commands (Windows or any host with the pinned tools):

```
bun run configure wasm-release     # installs the pinned emsdk into build/emsdk on first use
bun run build wasm-release         # build/wasm-release/bin/scx.js and scx.wasm
bun run web:build                  # build/web: scx.js, scx.wasm, runtime, apps, pages, fonts
bun run web:serve                  # http://127.0.0.1:8080/hello-solid.html and stress-daw.html?meters=signals|live
bun run web:measure                # headed Chromium, stress-daw, both variants, 300 warm-up + 2,000 frames
bun test tools/e2e/wasm.test.ts    # SCX_WASM_GPU=0 runs only the cases that need no GPU
```

Page URL settings: `scene=on` (hello-solid), `meters=live` (stress-daw), `labels=0`, `seed=N`, `width`, `height`, `scale` (device pixels
per logical point; default is devicePixelRatio), `gpu=0` (layout and tree only), `software=1` (allow a software adapter; never use it for numbers).

## How it fits together

* The browser creates the adapter and device **asynchronously**; the engine's C++ is synchronous. The page awaits both first and hands the
  device to Emscripten (`preinitializedWebGPUDevice`); `create_device` in `device_wasm.cc` takes it with `emscripten_webgpu_get_device()`.
  Rejected: JSPI or Asyncify (code size and a second control-flow mode for one start-up call), creating the device inside C++ with an
  async callback (the rest of the engine would have to wait for it).
* The surface is a `WGPUEmscriptenSurfaceSourceCanvasHTMLSelector` for `#scx-canvas`. The browser presents when the frame's task ends, so
  `present_frame()` is empty on the web; native calls `wgpuSurfacePresent`. `acquire` is the swap-chain texture request and is part of the numbers.
* Fonts reach the engine as bytes the page fetched (`FontEngine::load_family_from_memory`), not through a virtual file system.
* JS builds ops into the engine's own op and string buffers: the Host returns typed arrays that are views of the module's memory at the
  buffers' offsets, so no op is copied. (`packages/solid/src/host.ts` accepts either an `ArrayBuffer` or a typed array.)
* Events (M3): the page calls `scx_pointer(kind, x, y, time)`; the engine hit-tests, writes records into the event buffer (a fourth view in `buffers()`, rebuilt after memory growth) and the page calls the JS `dispatch` once per step. `scx_hit_test(x, y)` answers reads. A refused batch sets scratch slot 9 and the app is broken (D-61 Q5).
* No threads, no `SharedArrayBuffer`, so no COOP/COEP headers (D-23: the renderer runs on the frame's own thread).
* Emscripten 7.0.5 (emsdk `5ae2b46`, the newest tag when pinned; emdawnwebgpu needs 4.0.7 or newer) and emdawnwebgpu from **the same Dawn
  release** (v20261210.185708, commit 012d339b) as the native `dawn_windows_x64` pin, so `webgpu.h` is one header for both. Both are in
  `deps.lock.json` with their SHA-256. emsdk is installed by `tools/build/emsdk.ts` into the ignored `build/emsdk`; nothing outside the
  repository is touched. Yoga, HarfBuzz, FreeType and the rest build from source for WebAssembly through the same `scx_dependency` path.

## Ways it can break or give wrong numbers (all numbers: Helium 159.0.8154.58)

Each item names its E2E case in `tools/e2e/wasm.test.ts` or says why none exists.

1. **Memory growth detaches the views.** `ALLOW_MEMORY_GROWTH` replaces the module's `ArrayBuffer`; every typed array over the old one reads
   as empty and writes go nowhere. `buffers()` builds fresh views on every call, nothing stores `HEAPU8`, and OpWriter asks again when a
   view has length 0. Case: **[memory-growth]**, with and without a GPU (forces a 96 MB allocation, then toggles, applies, draws; tree and PNG are unchanged).
2. **No WebGPU, or no adapter.** A missing `navigator.gpu` or a null adapter throws a message that names it, not a blank canvas.
   **[no-webgpu]** (the property is removed before the page loads).
3. **Chrome fell back to SwiftShader and reports slow numbers as the GPU's.** The page reads `adapter.info` and `isFallbackAdapter`, treats
   SwiftShader, llvmpipe, WARP and "software" names as software, and refuses to start unless `?software=1`. The harness also refuses to
   report. **[software-refused]** starts a browser with `--use-webgpu-adapter=swiftshader`. The adapter proof is printed with every measurement.
4. **Canvas size and devicePixelRatio disagree with the window scale.** The canvas backing store is `round(logical * scale)`, the CSS size is
   the logical size, layout uses logical points and `scale` goes to paint. **[pixel-ratio]** forces devicePixelRatio 2 with the DevTools
   device-metrics override. A non-integer ratio (this machine runs 1.25) is the default in the measurements.
5. **A font does not load.** The page fetches the fonts before the engine is created and throws a message that names the failing URL.
   **[font-missing]** blocks the font request. (The glyph atlas path itself is covered by the native text-cache tests and by the equal PNGs.)
6. **rAF timing is read as work, and `performance.now()` is coarse.** `work` is measured inside one rAF callback (script, apply, layout,
   paint, encode, submit); `frame` is the time between two callbacks. D-46 checks the limits against `work`. The browser rounds
   `performance.now()` to 0.1 ms without cross-origin isolation (this page has none, on purpose); the resolution is measured and printed
   with every table, and a per-frame work of 1 ms therefore has a 10% quantum. **[timer]**.
   *Not measured:* the GPU's own execution time. `submit` returns when the commands are queued, as it does natively; the browser has no
   timestamp query that works without a flag, so GPU time is not in `work` or in `frame` except through back-pressure on the next acquire.
7. **A background tab is throttled.** The harness launches a foreground, headed window with `--disable-background-timer-throttling`,
   `--disable-renderer-backgrounding` and `--disable-backgrounding-occluded-windows`, and every frame checks `document.visibilityState`; a run
   with any hidden frame fails. **[foreground]** (the visible case). The hidden case is not tested: a headed window cannot be hidden on demand without the OS.
8. **Emscripten or emdawnwebgpu differs from native Dawn.** One Dawn release for both (**[pin-match]** reads `deps.lock.json`); the same C++ sources compile for both,
   so a removed or renamed `webgpu.h` symbol is a build error, not a runtime surprise. Whether Chrome's built-in Dawn matches the release (it does
   not: Chrome 159 ships its own) cannot be pinned; the PNG comparison below is the check that matters.
9. **The tree differs from native.** **[tree-dump]**: hello-solid scene off, on and after the toggle, and stress-daw frame 0 (both variants)
   equal the native `--tree` dumps with node ids removed. **[no-gpu-tree]**: Bun and the browser build the same stress-daw tree with no GPU.
10. **The picture differs from native.** **[png-diff]** compares the frame the engine drew with the native `--snap` PNG and reports the differing pixels and the percentage to `artifacts/e2e/wasm/report.json`; it never fails the run (target 0.5% or less). The frame is read from the engine's own render target, not from the canvas (item 16). Last run, Helium 159.0.8154.58: 0 of 64,000 pixels differ for each of the three hello-solid pictures and 0 of 1,296,000 for stress-daw in both variants (largest channel difference 0/255).
11. **Adapter and device creation are asynchronous.** The page awaits them before the module exists; a null device would fail the boot. **[device-order]**.
12. **A WGSL shader fails to compile in the browser's compiler (Tint in Chrome).** The page records the first uncaptured error and device loss;
    the harness fails a run that has one. **[gpu-error]** draws both apps. A shader error that the browser reports only as a console warning
    would show as a blank picture and a **[png-diff]** failure.
13. **The payload grows.** **[payload]** measures raw, gzip and brotli for the module and scripts and holds the brotli total under 3 MB (Phase 2).
14. **A refused batch is ignored.** `apply()` keeps the first refusal; the harness and **[gpu-error]** fail on it.
15. **Layout needs a frame the page did not draw.** `measure` applies and lays out first, as the native bridge does (covered by the equal hello-solid trees; the page has no measure call of its own).

16. **The canvas readback is not the frame.** Helium adds anti-fingerprinting noise to `toDataURL` and `getImageData`: reading the canvas of the same frame differs from the engine's own frame in 16,707 of 64,000 pixels (hello-solid, largest step 2/255), while the render-target readback is exact. So **[png-diff]** never reads the canvas. The engine copies the surface texture (it has `CopySrc`) to a buffer in the frame's own command buffer, starts `mapAsync`, and the page takes the bytes after it returns to the event loop (`Renderer::defer_capture`, `take_capture`; the web cannot block on a mapping, native still does). **[canvas-readback]** measures the gap and reports it, and never gates it, because other browsers do not add noise.

Not covered, and why: Safari, Firefox and Chrome on macOS or Linux (not installed or not run here); a hidden tab (see 7); real display
refresh (the rAF cadence is measured and printed, the monitor is not queried); Google Chrome stable itself (not installed here). Every number in this file comes from Helium 0.23.1.1 (Chromium 159.0.8154.58) on an RTX 5070 Ti, headed, and it shares Chromium 159's WebGPU implementation.

## Phase 2 M5: WebAssembly parity (D-61)

**One script interpreter.** The browser runs `ScriptMachine` (engine/scx/README.md), built into `scx.wasm` with the exports `_scx_script_load`, `_scx_script_next`, `_scx_script_resume`, `_scx_script_ms`, `_scx_script_path`, `_scx_script_error`, `_scx_script_log` and `_scx_script_tree_*`. `next` returns 0 (done), 1 (failed), or 2 to 5 for a pending input, wait, idle or snap. `engine/wasm/web/script-player.ts` (`playScript`) answers each: it dispatches the pointer records and runs a frame, moves the virtual clock, or captures the render target (`snap`, "capture pending" until the page returns to the event loop), then `resume`s. Bun runs the same player (`tools/web/node-run.ts`, no GPU, so a script with `snap` fails there with a message that says so).

**Virtual clock.** `?clock=virtual` replaces `setTimeout`, `setInterval`, the clear functions and `performance.now` with `virtual-clock.ts`, which follows the rules of `engine/runtime/src/timers.cc` (due time then creation order, one pass runs the timers that existed when it began, an interval re-arms before it runs, nesting beyond 5 waits 4 ms). `wait 500` equals native `--at 500`; **[virtual-clock]** runs the same timer fixture (`timer-lab`) both ways and compares the dumps.

**Pointer forwarding.** The page listens to `pointerdown`, `pointerup` and `pointermove` on the canvas and calls `scx_pointer` with CSS pixels from `getBoundingClientRect` (so a scrolled or offset canvas is right), at any devicePixelRatio: the engine works in logical points. **[pointer-ratio]** sends a real CDP mouse click (`Input.dispatchMouseEvent`) at devicePixelRatio 1, 1.25 and 2, with the canvas at the page origin and offset and scrolled, with a GPU and with `?gpu=0`, and the switch flips each time.

**Criterion 1 cases.** **[three-dumps]** the hello bundle's tree dump with ids at the first frame, after one tap and after two equals native (V8). **[png-parity]** the render-target PNGs at those three points (and before and after `tap.json`) against native at 1x and 2x, with D-64's rule: no pixel may be further off than the cap `tools/ref/caps.json` has for the browser's adapter (0 for Chromium on the RTX, the ceiling 2 for an adapter with no row). Last run, Helium 159.0.8154.58, RTX 5070 Ti: 0 of 64,000 pixels (1x) and 0 of 256,000 (2x) differ at all, largest channel difference 0. **[one-script]** Phase 1's `tap.json`, unchanged, gives the same dumps. **[script-fails]** a failing step stops the run with the step and the reason. **[no-gpu-script]** the script (tree steps only) runs in Bun and in headless Chrome with `?gpu=0`; a `snap` there fails with a message that names the missing GPU.

**Payload (P5).** Brotli (quality 11) of `scx.wasm`, `scx.js`, `runtime.js`, the app bundle and the page script; the fonts are on their own line. **[payload]** prints and holds the total under 3 MB for the hello page and the stress-daw page.

**Size flags.** `-Oz`, `-flto` and `--closure=1` were each tried alone against the same base; none reached the 5% brotli saving, so none was kept (numbers in D-61, "M5 results").

## What CI covers

The `wasm` job on Ubuntu installs the pinned emsdk, builds `scx.js`/`scx.wasm`, runs clang-tidy on the WebAssembly-only sources (`bun run lint:wasm`, tools/lint/README.md), builds the site, and runs the cases that need no GPU
(`SCX_WASM_GPU=0`: Bun and a headless Chrome with `?gpu=0`): [pin-match], [payload], [no-gpu-tree], [memory-growth] without a GPU, [no-webgpu], [font-missing], and since M5 [no-gpu-script], [script-fails], [virtual-clock] and [pointer-ratio] without a GPU.
It cannot cover WebGPU rendering, `[png-diff]`, `[tree-dump]` against native (no native build in that job), or any timing: the runner has no GPU, and a
software adapter's numbers are refused on purpose.
