# examples/stress-daw

The Phase 0 stress scene (plan M4a): a 1440x900 pt window with 30 tracks that each have a stereo meter, a horizontally scrolling arrangement of 2,000 clips with a playhead, and a vertically scrolling clip list of 10,000 rows (32,191 nodes). It runs in two variants that differ only in how the 60 meter bars get their level:

- `--meters signals` (default): the Solid app (`app/*.tsx`) sets 60 signals every frame, from a seeded PRNG. The host calls `scxApp.meters()` once per frame.
- `--meters live`: the bars are bound once (BIND_LIVE, `fill_level` to slots 0..59) and **C++ writes the slots each frame**. JS is not called on a frame at all.

In both variants the playhead and the two scroll offsets are live slots that C++ writes (the audio host would write them), so the only per-frame difference is the 60 meter writes. There is no C++ twin of the scene (optional in the brief): **not built**. `MeterModel` in `transport.cc` is a C++ copy of the JS meter arithmetic, used by the live-slot variant, and the E2E test shows both variants paint the same pixels.

The engine has no clipping, culling or ScrollView (Phase 4). Scrolling is `translate_x` / `translate_y`, a paint-only shift of a node and its subtree (new schema props 39 and 40), and the meters use `fill_level` (41). The engine **lays out and paints all 32,191 nodes every frame**, including the 10,000 text rows that are scrolled out of view; nothing was virtualized. Panes are drawn in an order where later ones cover what earlier ones spill over.

## Run

```
bun run build
build\win-release\bin\scx-stress-daw.exe --meters live            # a window, animating until closed
build\win-release\bin\scx-stress-daw.exe --meters live --bench    # 2,000 frames after 300 warm-up, writes perf.json
build\win-release\bin\scx-stress-daw.exe --headless --meters signals --bench --stall-test
```

Flags: `--meters signals|live`, `--headless`, `--no-labels`, `--seed N`, `--speed X`, `--scale S`, `--snap PNG --tree JSON --at-frame N` (headless), `--bench`, `--bench-frames N` (2000), `--warmup N` (300), `--stall-test`, `--stall-ms N` (1000), `--no-batch-bench`, `--perf-out PATH` (perf.json), `--static`, `--frames N`, `--bundle PATH`, `--font-dir DIR`. `SCX_PRESENT_MODE=immediate|mailbox` (read by engine/gpu) replaces Fifo for a run, and perf.json names it.

**Windowed or headless?** The numbers that count are windowed: `--bench` without `--headless` draws to the real swap chain and times each frame from before the tick to after `present`, so Fifo/vsync is in it. `--headless` draws to an offscreen texture (no present, no vsync) on the same GPU; it is only for the E2E test and for a run with no display. The 8 s memory read goes through `tools/bench` (`bun run bench -- --exe ... --args --meters live`), which starts the windowed app and reads private working set and GPU memory from the Windows counters. `tools/bench` runs it for the memory rows only; frame timing is this program's own, because tools/bench measures launch and idle, not per-frame cost.

## Ways this can fail

Written before the code. "E2E" is `tools/e2e/stress-daw.test.ts`.

| # | Failure | Check or reason |
| --- | --- | --- |
| 1 | The scene is not the scene (a missing meter, clip or row). | E2E: the tree dump has 30 meters / 60 bars, 2,000 clips, 10,000 rows and a playhead, in both variants. |
| 2 | **Frames skipped by on-demand draw (D-40) are never measured**, so percentiles look good (the loop sleeps unless invalidated). | The windowed run invalidates from every frame it draws and records every frame. E2E: a windowed `--bench` ends with exactly N measured frames and 0 frames whose playhead repeated the one before. A skipped frame would repeat it or hang to the timeout. |
| 3 | **Vsync (Fifo, D-31) caps the frame time** and hides the cost. | perf.json splits `acquire` and `present` from `record`/`submit`, and `work` is the frame without those two. perf.json names the present mode. E2E: the windowed default says `fifo`, and `SCX_PRESENT_MODE=immediate` says `immediate`. Whether the display rate caps a run depends on the monitor, so the E2E asserts no number. |
| 4 | **Warm-up in the percentiles.** | perf.json has `warmupFrames` and `measuredFrames`; every stage's `count` equals `measuredFrames` (E2E, 12 of 12 after 4 warm-up). |
| 5 | **Live-slot writes race paint** or paint reads a torn value. | Not testable by a test. D-23: the writes and the paint are one thread. Slots are relaxed atomics so a later render thread cannot read a torn float; two slots written one after the other (left, right) can come from two writes, accepted for meters. |
| 6 | **A meter value is never repainted** (stale frame, or a write that does not invalidate). | E2E: frame 0 and frame 30 differ inside the meter column and the playhead strip, in both variants; and the two variants' PNGs at frames 0 and 30 are byte-identical (a stale or wrong slot would differ). |
| 7 | **A scroll goes beyond its content.** | `Transport` ping-pongs inside extents read from the laid-out tree. E2E: the farthest value any of the three reached is within its extent and the lowest is 0 or above, at normal speed and at `--speed 3000` (hundreds of wraps in 20 frames). |
| 8 | The live-slot variant calls JS on an idle frame. | perf.json counts entries into the JS engine per frame. E2E: live has total 0, per-frame max 0 and JS time 0; signals has 3 per frame, so the counter is shown to work. |
| 9 | **The stall is measured from the wrong clock.** | The gap is from `steady_clock` stamps taken in C++ at the end of the frame before and the end of the stalled frame; perf.json names the clock. E2E: freeze >= 1,000 ms, > the JS time inside the stalled frame, the JS time >= 1,000 ms, and the playhead moves again after. |
| 10 | **Windows timer resolution** (15.6 ms rounding) quantizes times. | Nothing in the measurement sleeps: frames are timed with `steady_clock` (QueryPerformanceCounter), the stall is a `Date.now()` busy loop, and a windowed run's wake-ups come from present. Not asserted. |
| 11 | The snapshot is not deterministic. | E2E: the first frame of each variant, run twice, is byte-identical. |
| 12 | A debug build is measured. | The tables below are from `win-release` and say so; the E2E uses the default preset and asserts no time. |
| 13 | The 10,000-op batch times the wrong thing. | Timed by `Document::apply_time()` around `apply()` only, on a separate 10,000-view document (the scene's writer is JS's). E2E: 10,000 ops, 50 runs, all applied. A rejected run is reported (`refusal`), not timed silently; found while writing it (frame numbers). |
| 14 | A live binding on a layout prop would need layout every frame. | The decoder rejects BIND_LIVE on layout props (`prop_type_mismatch`, failure 31 in `engine/tree/src/decoder.cc`; ops-replay test). |

## Results

Windows 11, AMD Ryzen 9 9900X, NVIDIA RTX 5070 Ti (D3D11, discrete), V8 16.0.141.13, `win-release`, commit 5bf0cfb plus this change, seed 1. Windowed runs: 1440x900 pt window at 120 dpi, so the surface is 1800x1125 px (scale 1.25). 2,000 measured frames after 300 warm-up. Times are ms, p50 / p95 / p99.

| Run | frame | JS | apply | layout | paint (encode) | render | acquire | present |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| signals, windowed, Fifo | 31.37 / 35.73 / 39.94 | 0.11 / 0.14 / 0.19 | 0.02 / 0.02 / 0.03 | 0.00 | 17.26 / 20.42 / 24.60 | 13.68 / 15.43 / 17.72 | 0.01 | 0.06 / 0.09 / 0.11 |
| live, windowed, Fifo | 30.88 / 33.06 / 38.82 | 0 | 0 | 0.00 | 16.98 / 18.26 / 23.08 | 13.65 / 15.14 / 16.82 | 0.01 | 0.05 / 0.07 / 0.09 |
| signals, windowed, immediate | 30.98 / 32.93 / 38.28 | 0.11 / 0.14 / 0.19 | 0.01 / 0.02 / 0.02 | 0.00 | 17.00 / 17.75 / 22.83 | 13.55 / 15.13 / 17.14 | 0.01 | 0.05 / 0.07 / 0.08 |
| live, windowed, immediate | 30.90 / 33.27 / 38.16 | 0 | 0 | 0.00 | 17.00 / 18.30 / 22.56 | 13.71 / 15.14 / 16.55 | 0.01 | 0.05 / 0.08 / 0.10 |
| signals, headless (1x) | 30.01 / 30.95 / 31.38 | 0.10 / 0.12 / 0.29 | 0.01 / 0.02 / 0.02 | 0.00 | 16.89 / 17.44 / 17.85 | 12.73 / 13.51 / 13.76 | 0.03 | 0 |
| live, headless (1x) | 30.16 / 31.55 / 32.37 | 0 | 0 | 0.00 | 17.10 / 17.88 / 18.38 | 12.86 / 13.85 / 14.22 | 0.03 | 0 |

`render` is atlas upload plus `Renderer::render`: `record` (instances packed and encoded) is 6.2 ms and `submit` 7.3 ms at p50. Layout is 0 because nothing changes layout after the first frame. Frame time is not capped by vsync here: it is 31 ms with `acquire` and `present` near 0, because the CPU cost of painting 32k nodes is what limits it (present returns without waiting; the wait shows up in `submit`, if anywhere, and the run with `immediate` is the same).

Re-run on the final binary after the lint refactors (windowed, Fifo, 2,000 frames): signals frame 31.87 / 34.13 / 39.61, JS 0.09 / 0.12 / 0.17; live frame 31.21 / 33.76 / 39.86, JS 0, 0 JS entries; batch median / p95 0.94 / 1.29 (signals run) and 0.73 / 1.14 (live run); stall 1033.6 and 1033.0 ms. Same conclusions as the table.

| Criterion | Target | Measured | Result |
| --- | --- | --- | --- |
| Signal meters frame p50 | < 4 ms | 31.37 | **fail** |
| Signal meters frame p95 | < 6 ms | 35.73 | **fail** |
| Signal meters frame p99 | < 8.3 ms | 39.94 | **fail** |
| Signal JS p95 | < 2 ms | 0.14 | pass |
| Live-slot frame p99 | < 3 ms | 38.82 | **fail** |
| Live-slot idle JS | 0 calls | 0 entries, 0 ns over 2,000 frames | pass |
| 10,000-op batch apply (median / p95 of 50) | < 1.5 ms | 0.72 / 0.96 (signals run), 0.47 / 0.93 (live run) | pass |
| Memory, private working set at 8 s | < 150 MB | 116.4 MB signals, 99.0 MB live (3 runs each) | pass |

GPU memory of the process: 38.8 MB dedicated, both variants (private bytes 176 and 160 MB; the criterion reads working set). The batch numbers differ by run (0.47 to 0.95 median over six runs) because the machine, not the code, moves them; the p95 is under 1.5 ms in the six runs in the table; in the final re-run the signals run's p95 was 1.29 ms, still under.

Where the time goes (the finding): the engine paints every node every frame. Paint-encode (tree walk, text shaping for 10,000 labels, instance building) is 17 ms and GPU record+submit is 13.5 ms. The 10,000 text rows are reshaped each frame; there is no per-node text cache. Culling would be Phase 4 (not built, as instructed); an experiment with `--no-labels` is the cheapest way to size the text part.

### Stall (JS busy loop of 1,000 ms via `scxApp.stall()`, frame 2,300, meters running)

| Run | meters and playhead frozen | stalled frame | JS inside it | longest other gap |
| --- | --- | --- | --- | --- |
| signals, windowed, Fifo | 1031.4 ms | 1031.4 ms | 1000.3 ms | 50.0 ms |
| live, windowed, Fifo | 1031.1 ms | 1031.1 ms | 1000.3 ms | 42.5 ms |
| signals, windowed, immediate | 1033.3 ms | 1033.3 ms | 1000.5 ms | 42.4 ms |
| live, windowed, immediate | 1031.6 ms | 1031.6 ms | 1000.8 ms | 41.8 ms |
| signals, headless | 1031.8 ms | 1031.8 ms | 1000.5 ms | 35.7 ms |
| live, headless | 1032.1 ms | 1032.1 ms | 1000.3 ms | 37.4 ms |

The freeze is the JS time plus the one frame that draws after it. Both variants freeze for the same time: the live-slot variant is not protected, because the engine has one thread (D-23) and C++ writes the slots from the same thread that JS blocks. Protection from a stalled JS needs the slot writes and paint off the JS thread (Phase 4); it is not claimed here.

## What is not verified

- macOS (Metal, JSC): not run. See the Mac list in the milestone report.
- Whether the display's refresh rate would cap a faster scene: at 31 ms per frame it does not; a future run at a few ms per frame must check `present`/`acquire` again.
- The C++ twin: not built.
- Items 5 and 10 above have no test.
