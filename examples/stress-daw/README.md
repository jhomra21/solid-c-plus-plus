# examples/stress-daw

The Phase 0 stress scene (plan M4a): a 1440x900 pt window with 30 tracks that each have a stereo meter, a horizontally scrolling arrangement of 2,000 clips with a playhead, and a vertically scrolling clip list of 10,000 rows (32,191 nodes). It runs in two variants that differ only in how the 60 meter bars get their level:

- `--meters signals` (default): the Solid app (`app/*.tsx`) sets 60 signals every frame, from a seeded PRNG. The host calls `scxApp.meters()` once per frame.
- `--meters live`: the bars are bound once (BIND_LIVE, `fill_level` to slots 0..59) and **C++ writes the slots each frame**. JS is not called on a frame at all.

In both variants the playhead and the two scroll offsets are live slots that C++ writes (the audio host would write them), so the only per-frame difference is the 60 meter writes. There is no C++ twin of the scene (optional in the brief): **not built**. `MeterModel` in `transport.cc` is a C++ copy of the JS meter arithmetic, used by the live-slot variant, and the E2E test shows both variants paint the same pixels.

The engine has no ScrollView or clipping (Phase 4). Scrolling is `translate_x` / `translate_y`, a paint-only shift of a node and its subtree (new schema props 39 and 40), and the meters use `fill_level` (41). Since D-46 the engine **walks every node every frame but skips the emission of a node whose own box (and ink) is outside the window**, and it keeps the shaped text of each line in a byte-budgeted LRU cache. The tree is laid out and walked in full (32,191 nodes, 22,160 visited by paint); nothing is virtualized, no subtree is skipped and the instance buffer is rebuilt every frame. Panes are drawn in an order where later ones cover what earlier ones spill over.

## Run

```
bun run build
build\win-release\bin\scx-stress-daw.exe --meters live            # a window, animating until closed
build\win-release\bin\scx-stress-daw.exe --meters live --bench    # 2,000 frames after 300 warm-up, writes perf.json
build\win-release\bin\scx-stress-daw.exe --headless --meters signals --bench --stall-test
```

Flags: `--meters signals|live`, `--headless`, `--no-labels`, `--no-cull` (paint every node: the equality check and the "what did culling buy" run), `--text-cache-bytes N` (0 = the engine's 8 MiB), `--atlas-side PX` (512), `--rescale-after N --rescale-to S` (draw N frames at `--scale`, then at S), `--seed N`, `--speed X`, `--scale S`, `--snap PNG --tree JSON --at-frame N` (headless), `--bench`, `--bench-frames N` (2000), `--warmup N` (300), `--stall-test`, `--stall-ms N` (1000), `--no-batch-bench`, `--perf-out PATH` (perf.json), `--static`, `--frames N`, `--bundle PATH`, `--font-dir DIR`. `SCX_PRESENT_MODE=immediate|mailbox` (read by engine/gpu) replaces Fifo for a run, and perf.json names it.

**Windowed or headless?** The numbers that count are windowed: `--bench` without `--headless` draws to the real swap chain and times each frame from before the tick to after `present`, so Fifo/vsync is in it. `--headless` draws to an offscreen texture (no present, no vsync) on the same GPU; it is only for the E2E test and for a run with no display. The 8 s memory read goes through `tools/bench` (`bun run bench -- --exe ... --args --meters live`), which starts the windowed app and reads private working set and GPU memory from the Windows counters. `tools/bench` runs it for the memory rows only; frame timing is this program's own, because tools/bench measures launch and idle, not per-frame cost.

perf.json's `acquireAll` covers every frame drawn, warm-up included (the percentiles cover only the measured ones): the slowest acquire, its frame index and time since the first frame, and the count over 100 ms. The 1 s Mac acquire stall of D-53 did not reproduce on 1dc9ea6 (19 windowed runs, none over 34 ms), so its cause is open.

## Allocations per frame (D-58 F)

`perf.json` has `layout`: the passes of Yoga and the texts it asked the size of, in the measured frames and since the start. A frame that only moves meters has none of either.

`perf.json` has `allocsPerFrame`: how many times the frame thread called `operator new` during each measured frame, as `all`, `firstQuarter` and `lastQuarter` summaries (count, p50, p95, p99, max, mean). The quarters are the first and last quarter of the measured frames, after the warm-up.

**How it is counted.** `alloc/alloc_counter.cc` replaces the global `operator new` and `operator delete` (all forms, including the aligned ones) with `malloc` and `free` and a thread-local counter. It is compiled into `scx-stress-daw` only (and has its own `.clang-tidy` in `alloc/`, which turns off `cppcoreguidelines-no-malloc` and the parameter-name check for those two files, each with its reason), so the engine libraries (tree, text, GPU, JS host, V8) are counted exactly as they ship, and no other executable changes. A frame's count is the difference of the counter before the tick and after the draw call returns, on the thread that runs the frame. Not counted: allocations on other threads (the GPU startup worker, Dawn's and the driver's threads), `malloc` called directly, and work after `draw` returns (filling the frame record, which is reserved up front). The count includes JS: V8's own `new` calls in the signals variant.

**What the E2E checks.** `tools/e2e/stress-daw.test.ts` runs 100 warm-up and 400 measured frames headless in each variant and asserts that the counter counts something and that the last quarter's p50 and mean are no more than 5% (plus 1) above the first quarter's. A frame that makes a buffer anew, a container that is never cleared, or a leak makes more allocations the longer it runs, and fails that. A mutation that added `frame_index / 20` allocations to each frame moved the live variant's quarter means from 101.3 to 116.3, past the limit. A constant waste, however large, is not caught: the check is that the count does not grow. The numbers below are the record of the constant part.

**Numbers** (Windows 11, `win-debug`, the default preset, V8, seed 1, 300 warm-up and 600 measured frames, per frame):

| Run | p50 | p95 | p99 | max | first quarter p50 / mean | last quarter p50 / mean |
| --- | --- | --- | --- | --- | --- | --- |
| live, headless | 97 | 97 | 97 | 97 | 97 / 94.32 | 97 / 94.28 |
| signals, headless | 239 | 240 | 275 | 441 | 239 / 238.24 | 239 / 237.82 |
| live, windowed (Fifo) | 98 | 98 | 98 | 98 | 98 / 93.47 | 98 / 93.53 |

The live variant never calls JS on a frame, so its 97 to 98 allocations per frame are the engine's: apply, layout, paint, record and submit. The signals variant adds about 140: the JS call each frame and the ops it writes. The live variant's mean is a little under its p50, so a few frames allocate slightly fewer than the usual 97; their cause was not looked into. On macOS the mapped upload (D-54) adds one `new` per frame in `map_again` (frame_slots.cc); that path does not run on Windows. These counts are not yet reduced by any change; they are the baseline for the first-layout work in D-58.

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

Added with the text cache and per-node culling (D-46), before the code. "Text E2E" is `tools/e2e/text-cache.test.ts`.

| # | Failure | Check or reason |
| --- | --- | --- |
| 15 | **Stale shaped text** after a text, font size or font weight change: the node draws its cached old line. | Text E2E: a Solid update changes the text (then the size, then the weight); the picture after the update is byte-identical to a fresh process that starts with the new value. |
| 16 | **A change of scale** (window moved to another DPI, `--scale`) keeps quads or glyph bitmaps made for the old size. | E2E: `--rescale-after` draws at scale 1 then 2 in one process; the picture equals a fresh process at 2. Same again with an atlas too small to hold both scales. |
| 17 | **A glyph-atlas reset or a full atlas** leaves cached quads pointing at pixels that are gone, or draws garbage from the part of the frame made before the reset. | E2E: `--atlas-side` makes the atlas overflow when the scale changes; no "atlas is full" error, the picture equals a fresh process at the new scale, and perf.json counts the reset. |
| 18 | **Culling a node whose translated subtree is visible** (parent off the window, child translated in, either sign). | Text E2E: a fixture scene; cull-on and cull-off pictures are byte-identical at scale 1 and 2, and the child is on screen. |
| 19 | **Culling a node whose children overflow its rect.** | Same fixture: a 4x4 parent with a large child. |
| 20 | **A live-slot translate** moves a node into view and the cull test used the old position. | stress-daw E2E: the scroll offsets are live slots; cull-on and cull-off pictures are byte-identical at frames 0, 30, 400 and 3000, both variants, scale 1 and 2. |
| 21 | **Text ink past its box**: glyph bearings, or a column narrower than its line, put ink on screen while the box is off. | Text E2E: labels half in at each edge, and a line wider than its 10 pt column, equal the no-cull picture. The cull test pads the box by the font's ink bounds and by an upper bound on the line's advance. |
| 22 | **Cache memory growth.** | stress-daw E2E: the cache holds its byte budget through a scroll over all 10,000 rows with a small budget; evictions are counted and bytes never pass the budget. |
| 23 | **measure() and paint disagree** (layout sizes the line one way, paint draws another). | Both read one cache entry made by one shaping function and one rounding of the size to 26.6 units. Culling never trusts the layout width alone. |
| 24 | **Culling hides a perf regression**: the faster number comes from drawing less, not from caching. | perf.json records culled and emitted counts and the cache hit counters. E2E: a static scene shapes 0 lines per frame; a run with `--no-cull` draws the same pixels. |

Added with whole-subtree culling (cached subtree bounds). "Text E2E" is `tools/e2e/text-cache.test.ts`. Mutating the invalidation out (item 29) makes the stale-bounds Text E2E fail at 1x, 1.5x and 2x, which is how that test was shown to catch it.

| # | Failure | Check or reason |
| --- | --- | --- |
| 25 | **A child overflowing its parent's rect** is skipped with the parent. | The bounds of a node are the union of its own box and every child's bounds, not the node's rect. Text E2E: a grandchild 440 pt right of a parent that is 100 pt wide and off the window is drawn, 1x, 1.5x, 2x. |
| 26 | **A translated subtree** is skipped at its untranslated place. | A child's static translate is part of the parent's bounds; a node's own translate (static or live) is applied at paint time to its cached bounds. Text E2E: a child with `translateX` back into view under an off-window parent. stress-daw E2E: cull-on and cull-off pictures at the live scroll offsets. |
| 27 | **A live-slot translate baked into a cache** goes stale on the next frame. | A child with a translate bound to a live slot is left out of its parent's bounds, and the parent and every ancestor get `live_below`, so they are walked, never skipped whole. Live values change no bounds, so no frame recomputes any. stress-daw E2E: the scroll content and the playhead are such nodes, and the pictures are byte-identical to `--no-cull` (item 20). |
| 28 | **Text ink past the box, or a line wider than its column, in a skipped subtree.** | A text element's bounds use the same reach as the per-node test (face ink bounds, longest of box and `bytes * max_advance`) plus the 2 px slack, and the slack is added again when a subtree is tested. Text E2E: ink at each window edge with the parent off the window. |
| 29 | **Bounds stale after a layout, text, font size, fill or translate change**, or after a rolled-back batch: a subtree that should now be visible stays skipped. | `Tree::invalidate_bounds` clears a node and its ancestors on a changed rect (layout write), any layout prop, a text change, an insert or remove, a fill or translate prop, and a binding; a rollback clears every restored path. Text E2E: a layout change, a longer text and a bigger font size each move an off-window subtree into view; the picture after equals a fresh process that starts with the new values, and cull-on equals cull-off. |
| 30 | **Cost of keeping bounds**: recomputing per frame would cost more than the walk it saves. | Bounds are made lazily, only on a cleared path, children first. Live-slot values and `fill_level` change nothing in them and clear nothing. perf.json `paint` and `work` show the cost. |
| 31 | **A change of scale** reuses bounds made at another scale. | Bounds store their scale; a different scale makes them again. stress-daw E2E: `--rescale-after` (item 16) equals a fresh process. |
| 32 | **Counters lie**: `visited` dropping reads as a regression, or skipped nodes go uncounted. | perf.json has `skipped` (subtrees skipped whole) and `skippedNodes`; E2E: `visited + skippedNodes` is the `--no-cull` `visited`, and `--no-cull` skips none. |
Added with the allocation count (D-58 F). "E2E" is `tools/e2e/stress-daw.test.ts`.

| # | Failure | Check or reason |
| --- | --- | --- |
| 33 | **A frame allocates more the longer the run goes** (a buffer made again each frame, a container never cleared, a leak). | E2E: last quarter of the measured frames is no more than 5% (plus 1) above the first quarter, in both variants. Shown to fail with an added per-frame allocation that grows with the frame index. |
| 34 | **The counter counts nothing** (the replaced `operator new` is not the one linked). | E2E: the p50 allocations per frame is above 0. |
| 35 | **The counter changes what it measures** (time spent counting, or a slower allocator than the default). | The count is one add to a thread-local. The storage is `malloc`, which is what the default `operator new` calls on the MSVC runtime. Not measured: the `work` time with and without the counter. |
| 36 | **Allocations on other threads are missed.** | Counted on the frame thread only, by design (a count that mixes threads is not repeatable). The GPU worker finishes before the first frame. Not counted: Dawn's and the driver's threads. |

## Results

Windows 11, AMD Ryzen 9 9900X, NVIDIA RTX 5070 Ti (D3D11, discrete), V8 16.0.141.13, `win-release`, master 050d008 plus the D-46 change (uncommitted when measured), seed 1. Windowed runs: 1440x900 pt window at 120 dpi, surface 1800x1125 px (scale 1.25). 2,000 measured frames after 300 warm-up. Times are ms, p50 / p95 / p99.

**`work` and `frame`.** `frame` is the whole frame from before the tick to after `present`. `work` is `frame` minus `acquire` and `present`: JS, apply, layout, paint, record and submit, with the wait for the display (acquire, present, vsync) excluded. perf.json says so (`workDefinition`). The display here runs at about 165 Hz, so Fifo holds every frame to about 6.0 ms and `present` absorbs the wait: `frame` can never go below one refresh interval, however fast the engine is. The criteria are therefore checked against `work`, and `frame` is reported next to it. Before D-46 the two were equal within 0.1 ms (31 ms of work, no wait), so the old numbers are comparable.

### Before and after (windowed, Fifo)

| Run | work | frame | paint (encode) | record | submit | JS | present |
| --- | --- | --- | --- | --- | --- | --- | --- |
| signals, before | 31.4 / 35.7 / 39.9 (frame) | 31.37 / 35.73 / 39.94 | 17.26 / 20.42 / 24.60 | 6.2 (p50) | 7.3 (p50) | 0.11 / 0.14 / 0.19 | 0.06 |
| **signals, after** | **1.10 / 1.56 / 1.89** | 6.04 / 6.09 / 6.11 | 0.66 / 1.08 / 1.39 | 0.08 / 0.14 / 0.15 | 0.22 / 0.32 / 0.37 | 0.08 / 0.14 / 0.17 | 4.93 / 5.23 / 5.29 |
| live, before | 30.9 / 33.1 / 38.8 (frame) | 30.88 / 33.06 / 38.82 | 16.98 / 18.26 / 23.08 | 6.2 (p50) | 7.3 (p50) | 0 | 0.05 |
| **live, after** | **0.97 / 1.39 / 1.72** | 6.04 / 6.09 / 6.11 | 0.66 / 1.03 / 1.37 | 0.08 / 0.14 / 0.15 | 0.21 / 0.33 / 0.40 | 0 | 5.06 / 5.33 / 5.37 |

(Before: the old README did not split `work`; its frame had `acquire` and `present` near 0, so work = frame. The "before" record and submit are the p50s from that run.)

### What each part is worth (after; windowed, Fifo)

| Run | work | frame | paint | record | submit | visited / culled / emitted nodes | glyphs drawn | cache hits / misses / evictions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| signals, labels, cull | 1.10 / 1.56 / 1.89 | 6.04 / 6.09 / 6.11 | 0.66 / 1.08 / 1.39 | 0.08 | 0.22 | 22,160 / 21,458 / 669 | 628 | 152,900 / 1,100 / 0 (measured window) |
| signals, `--no-labels` | 0.57 / 0.87 / 1.02 | 6.04 / 6.10 / 6.17 | 0.21 / 0.38 / 0.52 | 0.05 | 0.17 | 12,160 / 11,504 / 623 | 214 | 62,000 / 0 / 0 |
| signals, `--no-cull`* | 18.59 / 21.46 / 25.64 | 18.66 / 21.55 / 25.75 | 5.04 / 6.10 / 7.25 | 6.29 | 7.13 | 22,160 / 0 / 22,127 | 90,214 | 20,062,000 / 0 / 5,991 |
| live, labels, cull | 0.97 / 1.39 / 1.72 | 6.04 / 6.09 / 6.11 | 0.66 / 1.03 / 1.37 | 0.08 | 0.21 | 22,160 / 21,458 / 669 | 628 | same as signals |
| live, `--no-labels` | 0.47 / 0.69 / 0.81 | 6.04 / 6.09 / 6.11 | 0.23 / 0.35 / 0.45 | 0.06 | 0.18 | 12,160 / 11,504 / 623 | 214 | same as signals |
| live, `--no-cull`* | 18.54 / 19.74 / 23.84 | 18.61 / 19.83 / 23.92 | 4.97 / 5.40 / 6.11 | 6.27 | 7.07 | 22,160 / 0 / 22,127 | 90,214 | same as signals |

\* `--no-cull` ran with the default 8 MiB budget. The full scene needs about that much (the cache held 8.39 MB), so it evicted 5,991 lines during warm-up and then settled with 0 misses in the 2,000 measured frames. The E2E gives its no-cull run a 64 MiB budget so it does not depend on that margin. Paint without culling is 5 ms, down from 17 ms, so caching alone saves about 12 ms of the 17; culling then saves the rest of paint and almost all of record and submit (the GPU work follows the instance count: 90,214 glyph quads against 628).

Cache counters over the whole run (warm-up included): labels, cull: 11,370 lines (4.83 MB, under the 8 MiB budget), 11,370 misses, 0 evictions, 0 atlas resets; misses while measured: 1,100 over 2,000 frames, at most 1 per frame (the rows that scroll into view for the first time). `bytesMax` 4,829,006.

Stage of the `work` left (signals, labels, p50 of 1.10 ms): paint 0.66, submit 0.22, record 0.08, JS 0.08, apply 0.01, layout 0. Paint was still the largest stage at that point because it visited all 22,160 nodes; the next section skips whole subtrees.

`present` is the wait for the display (4.9 to 5.1 ms p50), not engine cost.

### Criteria (Phase 0), against `work`; `frame` next to it

| Criterion | Target | `work` (p50 / p95 / p99) | `frame` | Result |
| --- | --- | --- | --- | --- |
| Signal meters frame p50 | < 4 ms | 1.10 | 6.04 | **pass** on `work`; the frame is held at the 165 Hz refresh |
| Signal meters frame p95 | < 6 ms | 1.56 | 6.09 | **pass** on `work` |
| Signal meters frame p99 | < 8.3 ms | 1.89 | 6.11 | **pass** on `work` |
| Signal JS p95 | < 2 ms | 0.14 | | pass |
| Live-slot frame p99 | < 3 ms | 1.72 | 6.11 | **pass** on `work` |
| Live-slot idle JS | 0 calls | 0 entries over 2,000 frames | | pass |
| 10,000-op batch apply (median of 50) | < 1.5 ms | 0.68 (signals run), 0.81 (live run); p95 1.22 and 1.10 | | pass |
| Memory, private working set at 8 s | < 150 MB | 107.9 MB signals, 87.2 MB live (Windows "Working Set - Private" counter, 3 runs each, see below) | | pass |

On the plain `frame` reading (frame p50 < 4 ms) the signals variant would **fail** at 6.04 ms on this 165 Hz display, because Fifo cannot present faster than the refresh. That is a property of the display, not the engine: the work of the frame is 1.1 ms. The milestone's own wording (D-46) is that `work` is the number to check.

Memory: `tools/bench` could not be used for this run: it failed in this session before launching anything (`ENOENT ... launch\attempt-1.csv`, PresentMon), and it failed the same way on `scx-hello-window.exe` (removed in M5), which this change does not touch. The read was done directly: start the windowed app, wait 8 s, read the `Working Set - Private` counter of that process (`\Process V2(name:pid)`): signals 107.9 / 108.0 / 107.9 MB, live 87.3 / 87.2 / 87.1 MB. The total working set (shared pages included) is 152.5 MB signals and 131.7 MB live; the old README's 116.4 / 99.0 MB were from `tools/bench`, whose exact counter was not recorded, so the two sets of numbers are not strictly comparable. The signals total working set is just above 150 MB, so a reading by that counter would fail: the criterion text says "private working set", and I used the counter of that name.

Batch apply: signals 0.68 median (p95 1.22), live 0.81 (p95 1.10); the previous README saw 0.47 to 0.95 between runs, so this is the same range.

### Stall, after D-46 (windowed, Fifo, `--stall-test`, frame 2,300)

| Run | freeze | stalled frame | JS inside it | longest other gap |
| --- | --- | --- | --- | --- |
| signals | 1003.6 ms | 1003.5 ms | 1001.1 ms | 6.4 ms |
| live | 1002.7 ms | 1002.7 ms | 1000.3 ms | 6.2 ms |

The freeze is now the JS time plus about 2 ms (it was +31 ms, one slow frame). The stall itself is unchanged and still a Phase 4 problem; the table below is the before.

### Stall before D-46 (JS busy loop of 1,000 ms via `scxApp.stall()`, frame 2,300, meters running)

| Run | meters and playhead frozen | stalled frame | JS inside it | longest other gap |
| --- | --- | --- | --- | --- |
| signals, windowed, Fifo | 1031.4 ms | 1031.4 ms | 1000.3 ms | 50.0 ms |
| live, windowed, Fifo | 1031.1 ms | 1031.1 ms | 1000.3 ms | 42.5 ms |
| signals, windowed, immediate | 1033.3 ms | 1033.3 ms | 1000.5 ms | 42.4 ms |
| live, windowed, immediate | 1031.6 ms | 1031.6 ms | 1000.8 ms | 41.8 ms |
| signals, headless | 1031.8 ms | 1031.8 ms | 1000.5 ms | 35.7 ms |
| live, headless | 1032.1 ms | 1032.1 ms | 1000.3 ms | 37.4 ms |

The freeze is the JS time plus the one frame that draws after it. Both variants freeze for the same time: the live-slot variant is not protected, because the engine has one thread (D-23) and C++ writes the slots from the same thread that JS blocks. Protection from a stalled JS needs the slot writes and paint off the JS thread (Phase 4); it is not claimed here.

## Results on the Mac, with whole-subtree culling

Apple M3 Pro, macOS 27.2, `mac-release` (V8 16.0.141.13) and `mac-release-jsc` (JavaScriptCore), seed 1, windowed, Fifo, 1440x900 pt window at 2x, 2,000 measured frames after 300 warm-up, 3 runs per row; each cell is the median of the three runs' p50 / p95 / p99, in ms. The display runs at 120 Hz, so `frame` is held at 8.2 ms and `present`/`acquire` absorb the wait; the criteria are checked on `work` (D-46).

| Run | work | frame | paint | JS | visited / culled / emitted nodes | subtrees skipped (nodes in them) |
| --- | --- | --- | --- | --- | --- | --- |
| V8, signals | 0.44 / 0.61 / 1.35 | 8.22 / 8.82 / 9.27 | 0.07 / 0.11 / 0.22 | 0.07 / 0.13 / 0.22 | 702 / 21,458 / 669 | 11,504 (21,458) |
| V8, live | 0.34 / 0.74 / 1.40 | 8.23 / 8.68 / 8.87 | 0.07 / 0.17 / 0.35 | 0 | 702 / 21,458 / 669 | 11,504 (21,458) |
| JSC, signals | 0.96 / 1.66 / 2.56 | 8.22 / 8.69 / 8.87 | 0.08 / 0.14 / 0.19 | 0.56 / 0.96 / 1.63 | 702 / 21,458 / 669 | 11,504 (21,458) |
| JSC, live | 0.36 / 0.50 / 0.60 | 8.22 / 8.64 / 9.00 | 0.07 / 0.13 / 0.17 | 0 | 702 / 21,458 / 669 | 11,504 (21,458) |

Before this change (per-node culling only, the whole tree walked: 22,160 nodes visited), the live-slot `work` p99 on this Mac was 4.13 ms (V8) and 4.15 ms (JSC). Visited nodes fall from 22,160 to 702 (a skipped subtree is not walked; `visited + skippedNodes` is 22,160 with `--no-cull`), and paint is 0.07 ms at p50 (no pre-change paint number was recorded on this Mac). The scroll content holds 10,000 rows, so each parent keeps the reach of its children in one array (`KidReach`) and tests them without loading the child nodes: the first version of this change, which loaded each child, left paint at 0.5 to 0.7 ms.

The p99 of a single run varies more than the p50 on this machine (V8 live 0.54 to 1.87 ms over three runs, JSC signals 1.79 to 2.69 ms); every run's p99 is under 3 ms.

### Criteria on the Mac (Phase 0), against `work`

| Criterion | Target | V8 signals | V8 live | JSC signals | JSC live | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Signal meters p50 | < 4 ms | 0.44 | | 0.96 | | pass on `work` |
| Signal meters p95 | < 6 ms | 0.61 | | 1.66 | | pass on `work` |
| Signal meters p99 | < 8.3 ms | 1.35 | | 2.56 | | pass on `work` |
| Live-slot p99 | < 3 ms | | 1.40 | | 0.60 | **pass** |
| JS p95 (signals) | < 2 ms | 0.13 | | 0.96 | | pass |
| Live-slot idle JS | 0 calls | | 0 entries | | 0 entries | pass |
| 10,000-op batch apply (median of 50) | < 1.5 ms | 0.46 | 0.48 | 0.50 | 0.44 | pass |

On the plain `frame` reading the signals p50 is 8.22 ms against the old < 4 ms target, because Fifo holds a frame to the 120 Hz refresh. That is the display, not the engine (see D-46).
### Memory on the Mac (Phase 0: < 150 MB) — still fails while animating

`bun run bench` (`--runs 5`, `phys_footprint` read 8 s after start, median and range; peak is `ri_lifetime_max_phys_footprint`), `mac-release`, V8:

| Run | Footprint | Peak | < 150 MB |
| --- | --- | --- | --- |
| live | 357.4 (356 to 358.6) | 472 (363 to 537; the high runs overlapped a lint run) | **fail** |
| signals | 373.0 (372.3 to 373.6) | 379.6 (373.8 to 470.9) | **fail** |
| `--static` | 145.5 (140.5 to 147.7) | 333.2 (328 to 342.6) | pass at 8 s, thin margin |
| live, `SCX_MAX_DRAWABLES=2` (before the paint change) | 348.1 (347.4 to 348.3) | 366.8 | fail |
| signals, `SCX_MAX_DRAWABLES=2` (before the paint change) | 366.9 (352.8 to 374.6) | 379.0 | fail |

Top three contributors in the live run (vmmap, 8 s): driver "owned physical footprint (graphics)" about 187 MB; IOSurface drawables about 59 MB (40 MB with two drawables); malloc about 63 MB (V8 heap about 44 MB). The cause of the first is unproven; see `engine/gpu/README.md`.
## What is not verified

- Windows after the subtree-culling change: not built or run here; CI compiles it.
- Mac memory: fails (see above); the cause of the driver-side regions is unproven.
- Frame p50/p95/p99 against the old < 4 / < 6 / < 8.3 ms targets: the display holds frames at 6.04 ms, so these hold on `work` only.
- Memory through `tools/bench`: it failed to start PresentMon capture in this session (also on hello-window, removed in M5); the numbers come from the Windows counter read by hand.
- The cache budget (8 MiB) is sized from this scene. A scene with more distinct lines on screen than the budget holds would miss every frame.
- Intel integrated GPU, macOS Metal/JSC: not run.
- The C++ twin: not built.
- Items 5 and 10 above have no test.
