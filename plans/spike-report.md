# Phase 0 spike report (M4d)

Date: 2026-12-13. Repository state: master at f2b4519.

This report uses only numbers recorded in `docs/decisions.md` (D-nn), the READMEs, `plans/m3b-jsc-comparison.md` and `plans/research/text-cache-culling.md`. Nothing was re-measured. Windows is an AMD Ryzen 9 9900X with an RTX 5070 Ti on D3D11. The Mac is an M3 Pro on Metal. Frame times are `work` (JS, apply, layout, paint, record, submit), p50 / p95 / p99, unless marked `frame`.

## 1. Summary

Phase 0 meets its exit criteria on both OSes, under the definitions the user chose: frame limits on `work` (D-46), Mac memory above a bare Metal window (D-53), startup limit on the two small apps (D-55), browser limit on `work` in Helium (D-49, D-52). Two of those definitions matter. On the plain `frame` number the signal-meter p50 limit (4 ms) fails, because Fifo holds a frame to the display refresh (6.04 ms on Windows, 8.2 ms on the Mac). On the plain Mac footprint the memory limit fails (about 294 MB against 150 MB).

The JS engine decision under the plan's rule is that V8 stays (D-44). Its p95 JS time is better than JavaScriptCore's, and JavaScriptCore wins startup only. The user is not asked.

Still open:
- the Mac startup pass has about 5 ms of margin;
- the Mac memory pass depends on D-53's definition;
- a one-second Mac acquire stall was seen earlier and has not reproduced;
- Chrome stable, Safari, Firefox, Intel iGPU and other hardware were not tested;
- the JS stall freezes the frame for about 1.03 s, which is the Phase 4 baseline.

## 2. Exit criteria

Targets are from `plans/native-engine-plan.md`, Phase 0. "Win" is Windows, RTX 5070 Ti, D3D11. "Mac" is the M3 Pro, V8 unless marked JSC.

| # | Criterion | Windows | Mac (V8) | Mac (JSC) | Result | Source |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Signal meters `work` p50 < 4 ms | 0.53 | 0.44 | 0.96 | Pass on `work` | D-50, stress-daw README |
| 2 | Signal meters `work` p95 < 6 ms | 0.83 | 0.61 | 1.66 | Pass on `work` | same |
| 3 | Signal meters `work` p99 < 8.3 ms | 0.97 | 1.35 | 2.56 | Pass on `work` | same |
| 4 | Signal JS time p95 < 2 ms | 0.14 (measured before subtree culling) | 0.13 | 0.96 | Pass | stress-daw README |
| 5 | Live-slot idle JS time is zero | 0 entries in 2,000 frames | 0 | 0 | Pass | stress-daw README |
| 6 | Live-slot `work` p99 < 3 ms | 0.81 | 1.40 | 0.60 | Pass on `work` | D-50, stress-daw README |
| 7 | 10,000-op batch < 1.5 ms (median of 50) | 0.68 signals, 0.81 live | 0.46 signals, 0.48 live | 0.50 signals, 0.44 live | Pass | stress-daw README (D-46 says 0.72 on Windows) |
| 8 | Cold start to first frame < 150 ms with snapshot, 20 launches | 136 (rune-hello-solid), 137 (hello-solid) | 142.0, 144.2 | 134.1, 126.5 (before the snapshot existed, D-44 run) | Pass on the small apps, Mac margin about 5 ms | D-55, D-49, D-44 |
| 8b | stress-daw startup (reported only) | 151.9 | 215.5 | not measured | Reported, no limit | D-51, D-55 |
| 9 | Memory with the stress scene < 150 MB | 91 private working set (D-54); 107.9 signals and 87.2 live (D-48) | 294 to 295 absolute, 83 to 100 above a bare Metal window (D-54) | not measured | Pass on Windows. Pass on the Mac under D-53's definition only | D-48, D-53, D-54 |
| 10 | Browser: p95 < 8.3 ms at 120 Hz, same script, same tree dump | Helium: `work` 0.60 / 0.90 / 1.10 at about 131.6 Hz, trees equal native | not measured | n/a | Pass on `work` in Helium | D-52 |
| 11 | Decision rule | n/a | V8 p95 JS 23.2 us against JSC 43.6 us (rune-hello-solid) | | V8 stays | D-44 |

Notes on the table:
- **Mac `work` conflict.** After D-54 (mapped upload) the engine/gpu README records Mac stress-daw `work` of 1.00 to 1.03 / 1.67 to 1.73 / 1.79 to 1.92 (live) and 1.20 / 2.00 / 2.27 (signals) over three runs. D-50 records 0.34 / 0.74 / 1.40 and 0.44 / 0.61 / 1.35. D-54 says `work` is unchanged. The runs are from different sessions. Both sets pass with wide margin.
- **Windows `work` after D-54.** D-54 gives 0.61 / 0.92 / 1.05 ms. D-50 gives 0.53 / 0.83 / 0.97 ms.
- **Windows memory conflict.** D-46 says 116 MB (via `tools/bench`). D-48 says 107.9 MB (signals) and 87.2 MB (live) from the private working set counter read by hand. The same D-48 note gives a total working set of 152.5 MB (signals), which would fail if that counter were the criterion. D-54 says 91 MB. The criterion says private working set, so 87 to 108 MB is the figure used.
- **Plain `frame` reading.** `frame` p50 is 6.04 ms on Windows (about 165 Hz display) and 8.2 ms on the Mac (120 Hz), so row 1 fails on `frame` on both. D-46 sets `work` as the number to check.
- **Startup pass is on the median.** D-47 says the Mac is "borderline at p95". D-55 says a second round on a busier Mac gave 154.7 and 155.8 ms.
- **JSC rows 8 and 9.** JSC startup comes from the M3b run, before the snapshot or any GPU-first change. JSC memory under the stress scene was not measured.

## 3. Deliverables

| Deliverable (plan, Phase 0) | Status | Milestone and source |
| --- | --- | --- |
| Cocoa and Win32 windows, Dawn swapchain, rounded-rect and glyph pipelines | Done. Windows defaults to D3D11, not D3D12 as the plan says | M1, be5018e and 555eb87; D-30, D-31, D-41 |
| Yoga layout, Latin text shaped once | Done. Shaped text is now cached (D-48) | M2, 5c7e69c; c4fb7c2 |
| Op buffer and live slots | Done | M2, D-34, D-35 |
| Event buffer | Not verified: no source records a measurement. LISTEN ops are validated and stored (D-34) | M2 |
| `scx-js` with both `scx-js-v8` and `scx-js-jsc` | Done. JSC is macOS only and not shipped | M3a 7e8e25c, M3b c71dbd1; D-43, D-44 |
| `@scx/solid` on Solid 2 with `@solidjs/universal` | Done. Uses `babel-preset-solid` 2.0.0-rc.2 | M3a; D-43 |
| `examples/stress-daw` (30 tracks, 2,000 clips, 10,000 rows) | Done | M4a, e8658c7; D-46 |
| Variant: meters through Solid signals | Done | D-46, D-48, D-50 |
| Variant: meters through live slots | Done | same |
| Variant: WASM build in Chrome | Done in Helium only | M4c, b9bcfb7; D-52 |
| Stall test | Done on Windows. Mac result not recorded | M4a; D-46 |
| V8 startup snapshot (moved into Phase 0 by D-45) | Done and kept. It saves 1 to 2.5 ms | M4b, fce4eaa; D-47 |
| Text cache and culling (added by D-46) | Done | c4fb7c2, c6661f5; D-48, D-50 |
| Mapped upload on Metal (added by D-53) | Done | b504b22, 1dc9ea6; D-54 |
| `plans/spike-report.md` | This file | M4d |

Extra work not in the plan: the Rune head-to-head (D-38 to D-44), the external bench harness (D-39), and the Windows launch work (D-42).

## 4. Tables

### 4.1 V8 against JSC (Mac, release builds, busy machine; D-44, `plans/m3b-jsc-comparison.md`)

| | V8 | JSC | Note |
| --- | --- | --- | --- |
| Stripped size, rune-hello-solid | 44.06 MB | 8.99 MB | JSC ships with macOS. V8 adds about 35 MB |
| Size as built | 60.08 MB | 12.28 MB | |
| Start to first frame, rune-hello-solid | 150.6 ms | 134.1 ms | 34.5 ms against 9.3 ms is time before `main` |
| Start to first frame, hello-solid | 143.7 ms | 126.5 ms | |
| Footprint at 8 s, rune-hello-solid | 34.8 MB | 35.9 MB | Peak about 220 MB for both |
| Footprint at 8 s, hello-solid | 39.8 MB | 40.6 MB | |
| JS time per frame p50 / p95 / p99, rune-hello-solid | 5.7 / 23.2 / 77.0 us | 29.6 / 43.6 / 83.7 us | |
| JS time per frame p50 / p95 / p99, hello-solid | 4.9 / 19.3 / 69.2 us | 29.0 / 51.5 / 138.1 us | |
| JS time per frame in stress-daw, signals | 0.07 / 0.13 / 0.22 ms | 0.56 / 0.96 / 1.63 ms | stress-daw README |
| Devtools | Chrome DevTools via the V8 inspector. In the pinned build, but our host does not serve it yet (Phase 3). Same tool as the browser | Safari Web Inspector via `JSGlobalContextSetInspectable`, macOS only. The call reads back true. Attaching Safari was not tried | D-44 |
| Idle CPU, rune-hello-solid | 0.01 ms/s | 0.13 ms/s | D-44 |

Differences under about 10% are not claims (the machine was busy). The JS time rows are microseconds in the first four lines and milliseconds in the stress-daw line.

### 4.2 Startup: median of 20 warm launches to first frame, ms

| App | OS | No snapshot | Snapshot | Code cache | Latest (snapshot, default) | Source |
| --- | --- | --- | --- | --- | --- | --- |
| rune-hello-solid | Win | 136.5 | 136.2 | not recorded | 136 | D-47, D-55 |
| hello-solid | Win | 162.5 | 162.0 | not recorded | 137 (after GPU-first, D-49) | D-47, D-49, D-55 |
| stress-daw | Win | 282.6 | 276.4 | not recorded | 151.9 (after GPU-first and the overlap, D-51) | D-47, D-49, D-51 |
| rune-hello-solid | Mac | 143.8 | 142.6 | "as good", no number | 142.0 | D-47, D-55 |
| hello-solid | Mac | 150.2 | 147.7 | same | 144.2 | D-47, D-55 |
| stress-daw | Mac | 237.1 | 235.3 | same | 215.5 | D-47, D-55 |

The no-snapshot and snapshot columns are from D-47, before the Windows GPU-first change. The Mac run-to-run noise is about 10 ms, so the 1 to 2.5 ms saving is inside it. The snapshot costs about 0.6 MB of memory and 0.56 MB of shipped size on Windows (D-47). Windows stress-daw intermediate values: 275 then 188 ms (D-49), and 191.6 then 151.9 ms (D-51). D-49 and D-51 give slightly different "before" values for the same step (188 against 191.6).

### 4.3 Stress scene before and after (windowed, Fifo, 2,000 frames after 300 warm-up)

| Step | Win signals `work` | Win live `work` | Mac V8 live `work` | Source |
| --- | --- | --- | --- | --- |
| Before: all labels shaped each frame, nothing culled | 31.4 / 35.7 / 39.9 | 30.9 / 33.1 / 38.8 | not measured | D-46, D-48 |
| Text cache only (`--no-cull`) | 18.59 / 21.46 / 25.64 | 18.54 / 19.74 / 23.84 | not measured | stress-daw README |
| Text cache and per-node culling | 1.10 / 1.56 / 1.89 | 0.97 / 1.39 / 1.72 | p99 4.13 (V8), 4.15 (JSC); p50 and p95 not recorded | D-48, D-50 |
| Plus subtree culling | 0.53 / 0.83 / 0.97 | 0.45 / 0.69 / 0.81 | 0.34 / 0.74 / 1.40 | D-50 |

What changed on Windows (D-48, D-50): glyph instances fell from 90,214 to 628, and nodes visited by paint fell from 22,160 to 702. Caching alone took paint from 17 to 5 ms. Paint was still 0.66 ms at p50 after per-node culling, because it visited every node (D-48). The Mac was not measured before subtree culling beyond the p99 above.

### 4.4 Memory breakdown

Mac (M3 Pro, 2880x1800 px drawable, animating, `phys_footprint` at 8 s; D-53, D-54, engine/gpu README):

| Part | MB | Source |
| --- | --- | --- |
| Bare Metal clear loop, no Dawn, no scx | 194 to 197 | D-53 |
| Bare Dawn clear loop | 197 | D-53 |
| Bare Dawn writing a buffer each frame (any blit) | 270 to 291 | D-53, README |
| scx stress-daw before D-54 | 356 to 373 | D-53 |
| scx stress-daw after mapped upload, live | 282.5 to 295 | D-54, README |
| scx minus bare Metal (limit 150) | 83 to 100 (D-54). 86 to 119 over five comparisons (README) | D-54, README |
| macOS animating layer, any size | about 107 | D-53 |
| Dawn blit encoder cost (removed by D-54) | about 72 | D-53, D-54 |
| scx own CPU memory (V8 about 44) | about 65 | D-53 |
| `--static` run, one frame | 142 to 145.5 | README, D-50 |

Windows (RTX 5070 Ti, D3D11):

| Reading | MB | Source |
| --- | --- | --- |
| Private working set, signals / live | 107.9 / 87.2 | D-48 |
| Total working set, signals / live | 152.5 / 131.7 | stress-daw README |
| Private working set after D-54 | 91 (variant not stated) | D-54 |
| Earlier `tools/bench` read | 116 | D-46 |
| GPU memory for stress-daw | not measured | |
| hello scene, scx D3D11, working set / GPU | 16.9 / 14.9 | D-42 |

### 4.5 Stall test (JS busy loop of 1,000 ms, meters running, frame 2,300)

| Run | Frozen (ms) | JS inside it (ms) | Source |
| --- | --- | --- | --- |
| Windows signals, windowed, Fifo, before D-46 | 1031.4 | 1000.3 | stress-daw README, D-46 |
| Windows live, windowed, Fifo, before D-46 | 1031.1 | 1000.3 | same |
| Windows signals / live, immediate present | 1033.3 / 1031.6 | 1000.5 / 1000.8 | same |
| Windows signals / live, headless | 1031.8 / 1032.1 | 1000.5 / 1000.3 | same |
| Windows signals / live, after D-46 | 1003.6 / 1002.7 | 1001.1 / 1000.3 | same |
| Mac | not recorded | | |

The baseline for Phase 4 is about 1,030 ms before D-46 and about 1,003 ms after it (the extra frame got faster). The live-slot variant freezes just as long, because C++ writes the slots on the thread JS blocks (D-23). The README says protection needs slot writes and paint off the JS thread.

### 4.6 10,000-op batch (median of 50, `Document::apply_time()`)

| Platform | ms | Source |
| --- | --- | --- |
| Windows, signals / live | 0.68 / 0.81 (p95 1.22 / 1.10). D-46 says 0.72 | stress-daw README, D-46 |
| Mac V8, signals / live | 0.46 / 0.48 | stress-daw README |
| Mac JSC, signals / live | 0.50 / 0.44 | stress-daw README |

Limit: 1.5 ms. The earlier README saw 0.47 to 0.95 ms between Windows runs.

### 4.7 WASM (Helium 0.23.1.1, Chromium 159.0.8154.58, RTX 5070 Ti; D-52, engine/wasm README)

| Item | Value |
| --- | --- |
| Payload raw / gzip / brotli | 2.29 / 0.85 / 0.67 MB (`scx.wasm` 612 KB brotli). Phase 2 target: under 3 MB |
| stress-daw `work` p50 / p95 / p99 | 0.60 / 0.90 / 1.10 ms, both meter variants, about 131.6 Hz. `performance.now` resolution 0.1 ms |
| Tree dump against native (ids stripped) | Equal: rune-hello-solid (off, on, after toggle) and stress-daw frame 0 |
| Pixels, engine render target against native | 0 of 64,000 differ (three rune-hello-solid pictures), 0 of 1,296,000 (stress-daw, both variants) |
| Pixels through the canvas | 16,707 of 64,000 differ, by up to 2 levels. Helium's anti-fingerprinting noise. Not a gate |
| GPU execution time | not measured (no timestamp query without a flag) |

### 4.8 Rune comparison

Windows, 420x400 points, RTX 5070 Ti, release builds. Rune `hello` is the reference. All values are medians as recorded.

| Metric | Rune | scx C++ D3D11 | scx C++ D3D12 | scx Solid on V8 | Source |
| --- | --- | --- | --- | --- | --- |
| Private working set (MB) | 56.5 | 16.9 | 47.4 | 19.4 | D-42, D-43 |
| GPU memory (MB) | 31.8 | 14.9 | 41.8 | not recorded | D-42 |
| Launch to first frame (ms) | 23 (CPU first frame), 214 (GPU-first) | 141 (144 in D-43) | 216 | 150 (D-43), 136 (D-47, D-55) | D-42, D-43, D-47 |
| Shipped size (MB) | 39.65 | 16.92 | not recorded | 45.19 | D-40, D-43 |
| Idle CPU and presents | 0 | 0 | 0 | not recorded | D-40 |

Rune's `hello-perf` launch of 23 ms is a CPU-drawn first frame. scx has none (D-41, deferred). D-40 recorded 67 MB working set and 42.3 MB GPU for D3D12 and 179 ms launch for D3D11. D-42 later cut these to the values above. D-39's first baseline (91.9 MB, 346 ms) used a different window size and is not a comparison.

Mac, 420x400 points, M3 Pro (D-44, pixel-sampled launch):

| Metric | Rune hello | scx rune-hello | scx Solid V8 | scx Solid JSC |
| --- | --- | --- | --- | --- |
| Footprint at 8 s | 25.5 MB | 31.2 MB | 34.8 MB | 35.9 MB |
| Peak footprint | 148.6 MB | 215.6 MB | 219.3 MB | 219.9 MB |
| Launch | 154.8 ms | 169.2 ms | 301.9 ms | 158.7 ms |
| Idle CPU | 0.16 ms/s | 0.02 | 0.01 | 0.13 |
| Shipped (stripped) | 34.4 to 36.1 MB | 12.5 MB (8.5 stripped) | 60.55 MB (42.8 stripped, D-43) | 12.75 MB |

Mac conflicts and caveats: the D-44 V8 pixel launch of 301.9 ms is twice its 151 ms trace, and D-44 calls this unexplained. D-55 later reports 142.0 ms for the same app with the startup trace. The two methods differ, so the Mac "launch" rows from D-44 and D-55 are not comparable. D-39 gives Rune's Mac memory as 26 MB and its binary as 34.4 MiB. D-44 gives 25.5 MB and 36.1 MB.

## 5. What we learned

- **Text shaping and off-screen nodes dominated cost.** Without labels the frame's own work was 0.65 ms. With about 20,000 labels shaped every frame it was 31 ms (D-46). A text cache cut it to 1.1 ms, and per-node then subtree culling to about 0.5 ms (D-48, D-50). The research (`plans/research/text-cache-culling.md`) found Rune, GPUI, Skia and Blink all cache shaped lines and cull in paint.
- **The frame limit needs a definition.** A fast engine cannot beat the display refresh under Fifo. Checking `work` follows Rune's own perf monitor, which keeps acquire and present out of its work stages (D-46).
- **GPU startup dominates launch.** About 110 ms of the 141 ms Windows launch is the driver loading the device (D-42). JS startup is about 7 ms (D-43). Picking the adapter by LUID, a shader cache, a background GPU thread and GPU-first start in every example got the small apps under 150 ms (D-42, D-49).
- **The snapshot gives little.** It saves 1 to 2.5 ms, hidden by the GPU start and below the Mac's noise (D-47). We kept it, as the user chose, and the decision is now open again for this report (see section 7).
- **Startup and first layout overlap.** In stress-daw the first full layout shapes every label (about 47 ms). Running it during the GPU wait cut the Windows median from 191.6 to 151.9 ms (D-51). On the Mac, the window is created after the JS and layout runs after the window, all on the main thread (D-55).
- **The macOS blit memory cost.** Any blit encoder in a frame that keeps presenting adds about 72 MB of driver memory, whatever the write size (D-53). Writing into mapped Shared buffers removes it. Rune found the same cost and the same fix (D-54). Why the driver holds the memory is unknown.
- **Mac memory has a floor.** A bare Metal window animating at 2880x1800 already uses 195 MB (D-53). That is why D-53 measures above it.
- **Helium canvas noise.** Helium alters canvas readback, so the E2E reads the engine's own render target and the canvas gap is only reported (D-52).
- **Mac startup is dominated by the OS.** Loading before `main` is about 32 ms and Cocoa window creation 58 to 67 ms (D-55). About 33 ms between the scene being built and the first frame has no mark (D-55).
- **D3D11 beat D3D12 on this GPU.** Same pixels, half the memory, faster launch (D-40, D-41).
- **V8 against JSC.** JSC is lighter (9 MB against 44 MB, 17 ms faster to launch), but V8's JS time is lower per call and it is the same tool as the browser build (D-44). JSC needs a private API and a watchdog thread for limits.

## 6. Open items and risks

Carried into Phase 1 and later:
- **1 s Mac acquire stall.** Seen once per windowed run before D-53 and not reproduced in 19 runs on 1dc9ea6. `perf.json` now records `acquireAll` so the next one can be placed (D-53, D-55).
- **D-54 follow-ups.** A single `FrameBinding` type for both upload strategies. Check whether requesting `CopySrc` only when capturing lowers the footprint. Find out whether the 72 MB is a one-time pool. Also, the mapped path needs Dawn's unsafe `allow_unsafe_apis` on macOS.
- **PresentMon.** It exits 0 and writes no CSV on this PC since 2026-12-12. A reboot may clear it. Memory was read by hand (D-48, D-49).
- **Other hardware.** Intel iGPU and any other adapter are not measured. D-41 wants a D3D12 against D3D11 check there, since Rune's ladder shows D3D12 cheaper on Intel.
- **Browsers.** Only Helium on Windows is tested. Chrome stable, Chrome on Mac or Linux, Safari, Firefox, a hidden tab and the WebGL2 fallback are not (D-52, D-09).
- **CPU-drawn first frame.** Deferred (D-41). Rune shows its label at 23 ms. scx is at 141 ms on the same GPU.
- **Watchdog.** Infinite loops and out-of-memory are only recorded (exit 70). A watchdog is later work (D-43).
- **V8 fatal crash.** `new ArrayBuffer(2**45)` kills the process with exit 133. The watchdog work must cover it (D-44).
- **Private JSC API.** `JSGlobalContextSetUnhandledRejectionCallback`. Acceptable only because JSC is not shipped (D-44).
- **Release-candidate preset.** `babel-preset-solid` 2.0.0-rc.2 is the only build for Solid 2. Revisit when 2.0 is final (D-43).
- **Mac first launch.** A freshly built binary spends about 500 ms before `main` on its first launch, likely a macOS file check. Unconfirmed, and it matters for first launch after install (D-47).
- **Thin Mac startup margin.** The two small apps pass by about 5 ms, and a busier Mac gave 154.7 and 155.8 ms (D-55).
- **V8 sandbox is off.** The pinned build has no sandbox (D-29). Revisit before running untrusted code.
- **Text cache budget.** 8 MiB. A scene with more distinct visible lines than that would miss every frame (D-48).
- **Unmeasured.** Mac stall test, Mac numbers before the text cache, JSC memory under the stress scene, Windows GPU memory under stress, and GPU execution time in the browser.
- **Plan wording.** The plan says Metal and D3D12. Windows now defaults to D3D11 (D-41).

## 7. Recommendation

Close Phase 0 and start Phase 1.

The decision rule does not need the user. It stays with V8 (D-44). Nothing here triggers "stop and ask".

The user should still confirm these before Phase 1:
1. The snapshot. D-47 says to decide again here with both platforms' numbers. It saves 1 to 2.5 ms, costs 0.6 MB of memory and 0.56 MB of shipped size, and adds a blob format with its own header and failure list. The numbers favour dropping it. The user chose to keep it, so this is the user's call.
2. The carried definitions: `work` for frames, the Mac memory baseline, and the small-app startup scope. All three were chosen by the user. A reader who uses the plain numbers will see failures.
3. Whether the 5 ms Mac startup margin needs work in Phase 1 (window creation, the unmarked 33 ms) or waits for the CPU-first-frame decision.

The Phase 4 render thread now has a measured baseline: the 1,030 ms freeze.
