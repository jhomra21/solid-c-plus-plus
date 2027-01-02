# scx (the runner)

`scx::run(AppSpec<State>, argc, argv)` in `scx/scx.h` is the one entry point of a C++ app (D-57, Phase 1 M1). It parses the flags, starts the GPU first (D-42), and then either runs the windowed frame loop or renders headless. `scx/frame_renderer.h` (`scx-frame`, `scx::FrameRenderer`) is the frame pipeline: layout, paint, atlas upload and render for one `tree::Document`. It moved here from `scx-headless`, because windowed and offscreen frames both use it and the WASM build links it without the runner.

```cpp
struct State { bool on = false; };

int main(int argc, char** argv) {
  return scx::run(scx::AppSpec<State>("hello")
                      .size(320, 200)                       // --snap size, and the window's unless set below
                      .window_size(420, 400)
                      .background(kBackground)
                      .font("Inter-SemiBold.ttf", 600)      // a file in assets/fonts (or --font-dir)
                      .view(view)                           // tree::Element(const State&), called once in M1
                      .scene("off", [](State& s) { s.on = false; })
                      .scene("on", [](State& s) { s.on = true; }),
                  argc, argv);
}
```

A scene is a named change to the initial state, applied before the view runs. The first scene is the default. Since M4 handlers change the state after that and the view is called again (see "State, input, `--script`, `--trace` and `--at`" below).

## Flags

| Flag | Meaning |
| --- | --- |
| `--snap out.png` | Render offscreen and write a PNG of the device size. No window. |
| `--tree out.json` | Lay the tree out and write the dump (`schema/generated/tree-dump.schema.json`). No window and no GPU unless `--snap` is also given. |
| `--script file.json` | Run the steps of the file (pointer, wait, snap, tree, assert) against the scene, headless, on the virtual clock. See the section below. |
| `--trace file.jsonl` | One JSON line per input record, event record, view call, applied batch and drawn frame. Headless or windowed. |
| `--at ms` | Move the virtual clock to this time (timers run) before the outputs. Headless only; a window uses the real clock. |
| `--hit x,y` | Lay the tree out, find the topmost node at the point (window logical points, two finite numbers) and print one line, `{"type":"hit","x":..,"y":..,"key":"name"|null,"id":N|null}`. No window and no GPU unless `--snap` is also given; no events are dispatched. `key` is null when nothing is hit or the node has no key. |
| `--scene NAME` | The scene to build. Works headless and windowed. |
| `--size WxH` | Logical size in points, two positive whole numbers. Default: the app's size (headless) or the window size. |
| `--scale S` | Device pixels per point, a number above 0 and at most 8. Default 1 headless; the display's in a window. |
| `--list-scenes` | Print the scene names, one per line, and exit 0. |
| `--font-dir DIR` | Where the app's font files are. Default: `assets/fonts` of this checkout, as compiled in. |
| `--title TEXT` | Windowed: the window title. |
| `--frames N`, `--exit-after-ms N` | Windowed, for tests: close after N frames, or after N milliseconds. |
| `--log-frames` | Windowed: one JSON line on stdout per frame drawn. |
| `--window-snap out.png` | Windowed, for tests: write the first frame as presented, then exit. |
| `--show early\|late` | Windowed: show the window at creation, or (default) after its first frame (D-42). |
| `--op-words N` | The op buffer's size in words (at least 64; default 65536). A small one makes the writer flush chunks while it builds the scene; the tree must not change. Headless and windowed. |
| `--bench` | Windowed: draw forced frames (a static tree draws nothing, D-40), and after `--warmup` + `--bench-frames` of them write `perf.json` (below) and close. |
| `--bench-frames N` | With `--bench`: the frames that are measured. Default 2000. |
| `--warmup N` | With `--bench`: frames drawn and thrown away first. Default 300. |
| `--perf-out FILE` | With `--bench`: write the report there too (it is always printed to stdout as one line). |
| `--bench-touch N` | With `--bench`: before every frame change the fill of N drawing nodes (every k-th in tree order, the root excepted). N above the number of drawing nodes touches all of them (the report says how many: `edit.targets`). One of the three edit flags at a time. |
| `--bench-move N` | With `--bench`: before every frame move N drawing nodes by one point (their bounds change, so the batch is rebuilt). |
| `--bench-cold` | With `--bench`: forget the kept frame before every frame, so each one is a first frame (whole damage, batch rebuilt). |
| `--bench-clock warm\|quiet` | With `--bench`: `warm` (the default) runs a helper thread that keeps one other core busy for the length of the run; `quiet` does not. `perf.json` says which in `clock`; stderr has the line `<app>: bench clock: warm` or `quiet`. See "The warm clock" below. |

A flag that takes a value takes the next argument; a value that starts with `--` is a missing value. A repeated flag: the last one wins. `--flag=value` is not accepted.

`SCX_GPU_ADAPTER=warp|none`, `SCX_GPU_BACKEND` and `SCX_TRACE_STARTUP=1` work as in `engine/gpu` and `engine/core`. `SCX_GPU_ADAPTER=none` makes the adapter request fail, which is how the E2E test covers "no GPU adapter" on a machine that has one.

## Exit codes and the failure list

Exit 0 is success. Exit 1 is a failure while running (a font that will not load, a scene the tree refused, a GPU error). Exit 2 is a request the runner cannot honor, found before any work: it prints **one line** to stderr, `<app name>: <message>`, and no output file is created or touched.

Written before the code (D-18). Rows 1 to 11 are cases in `tools/e2e/hello.test.ts`; rows 22 and 23 are in `tools/e2e/bench.test.ts`:

| # | Failure | Exit | Message names |
| --- | --- | --- | --- |
| 1 | Unknown flag (`--bogus`, or `--size=1x1`) | 2 | the flag |
| 2 | A flag with no value after it, or a value that starts with `--` | 2 | the flag |
| 3 | Unknown scene | 2 | the scene, and the scenes there are |
| 4 | `--size` that is not `WxH` of positive whole numbers, is zero (`0x100`), or is huge (a device side above 16384 pixels, size times scale) | 2 | `--size` and the limit |
| 5 | `--scale` that is not a number, is not finite, is 0 or negative, or is above 8 | 2 | `--scale` |
| 6 | An output path (`--snap`, `--tree`, `--window-snap`) that cannot be written: a parent that is a file, a directory, an empty path, or no permission | 2 | the path |
| 7 | `--snap` and no GPU adapter (`SCX_GPU_ADAPTER=none`) | 2 | `--snap` and the adapter message |
| 8 | A windowed-only flag (`--frames`, `--exit-after-ms`, `--log-frames`, `--window-snap`, `--show`, `--title`, `--bench` and its flags) together with `--snap`, `--tree`, `--hit` or `--list-scenes`; or `--scale` with none of `--snap`, `--tree`, `--hit` and `--list-scenes` | 2 | both flags |
| 9 | `--font-dir` that is not a directory | 2 | the path |
| 10 | `--frames` or `--exit-after-ms` that is not a positive whole number | 2 | the flag |
| 11 | `--hit` that is not `x,y` (one number, three numbers, text, `nan`, `inf`) | 2 | `--hit` |
| 22 | `--bench-frames`, `--warmup`, `--perf-out`, `--bench-touch`, `--bench-move`, `--bench-cold` or `--bench-clock` without `--bench` (or with `--script`); two of the three edit flags together; `--bench-touch 0`; `--bench` with `--frames`, `--exit-after-ms` or `--window-snap` (it counts its own frames and closes); `--bench-frames 0`; `--bench-clock` with a value other than `warm` or `quiet`; a `--perf-out` path that cannot be written | 2 | the flags |
| 23 | `--op-words` that is not a whole number of at least 64 | 2 | `--op-words` |

Not exit 2, and covered elsewhere: a font file missing from a valid directory (1), a scene the decoder refuses (1), a GPU validation error (1). Failure 6 is checked before rendering, by opening the file for append and removing it again when it did not exist. A write that fails later (disk full) is exit 1.

`--tree` and `--hit` alone never create a GPU device, so it works with no adapter.

## Frames: damage, run batching and `--bench` (Phase 1 M5)

**Incremental damage and batch reuse (D-59).** The tree marks the slots a mutation can change (`Tree::paint_mark`: self or subtree); paint writes a `NodeSpan` per node (where its subtree landed in the scene) and the compare looks only at the marked spans, old against new, with the full compare as the fallback (first frame, resize, a rollback, more than 1,024 marks, more than half the instances dirty). The batched scene is kept: drawn again when nothing differs, patched in place when the changed instances keep their count, kind and layer bounds, rebuilt otherwise. `SCX_DAMAGE_CHECK=1` (and `scx-ops-replay --damage-check`) checks every frame against the full compare and a fresh batch; it allocates, so timed runs use `SCX_DAMAGE_CHECK=0`. The results are in D-59.

**Damage (D-57 Q2).** Every windowed frame compares the scene it painted with the last one (`engine/tree/include/scx/tree/damage.h`) and gets the union of what changed, in device pixels: an instance that was added, removed, changed (a prop, a text, a live slot, a transform or a clip) or moved in draw order counts with its old and its new bounds, a shadow with its blur reach (three sigma), and everything is cut to the viewport and rounded outward. A value that is not a number damages the whole viewport. The first frame, a frame after a resize or an expose, and a frame with a new atlas are whole. Frames are still drawn whole: the damage is reported, not used to clip the draw. A frame whose damage is empty is **not rendered and not presented** (the window was asked for a frame by a batch that drew nothing different, D-40); `--frames`, `--bench` and `--window-snap` force every frame. The trace's `frame` line says it: `{"type":"frame",...,"drawn":true,"damage":[x,y,w,h]}`, or `"drawn":false,"damage":null` for the skipped one; headless snapshots in one run report what changed since the last snapshot. `scx-ops-replay --damage --scale S` prints the damage after each record, with no GPU.

**Run batching.** Paint emits instances in tree order, and a box, its text and the next box alternate between the rect and the glyph pipeline: one draw call per switch. `engine/tree/include/scx/tree/batch.h` regroups them into layers (rects, glyphs, rects...) so that two instances which overlap keep their order and the rest share draw calls. The picture is the same (the bounds are a superset of what the shader writes; `tools/e2e/goldens.test.ts` holds a golden made with batching off).

**Why a frame was asked for.** A windowed trace frame line has `"cause"`: `first` (the first frame), the OS events handled since the last frame (`resize`, `expose`, joined with `+`; the Mac sends an expose when the window first becomes visible, and the stats line counts `resized` and `exposed`, with `appFrames`, the drawn frames after the first that something invalidated, also when an OS event shared them and named the cause, `wakes`, the returns from the OS wait, `timedWakes`, those that ran to the app's own deadline rather than ending for an OS message, `deadlines`, the turns on which a deadline had passed, and `jsEntries`), or `invalidate` (a tree change, a timer or a requested frame, when no OS event came). An idle window draws no `invalidate` frame, however slow the machine is; the idle test asserts that and that every other frame has an OS event to account for it, with no time limit.

**When it runs (adaptive).** The pass costs CPU and removes draw calls, so it only pays when a frame has many short runs. Paint knows both numbers before it batches: the draw runs in tree order and the instances (rects plus glyphs). It batches when `runs >= 256` and `instances <= 4 * runs` (an average run of at most 4 instances); otherwise the frame is drawn in tree order. The constants are `kBatchMinRuns` and `kBatchMaxRunLength` in `batch.h`, and `SCX_BATCH=on|off` forces every frame on or off for a measurement (unset or anything else: automatic). The cost does not allocate in steady state (the scratch is kept, D-58 F) and is about 75 ns per instance on the 5,000-node scene and 150 ns on stress-daw (Windows, release). A smaller or larger grid cell (8, 16, 64, 128 px instead of 32) and a cell-local copy of the bounds with a per-cell layer ceiling did not make it cheaper, so the pass is unchanged.

| Windows, RTX 5070 Ti, D3D11, release | runs before / after | instances | run length | batcher p50 | `work` p50 / p95, batching on | `work` p50 / p95, batching off | rule |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `bench-static` (5,431 nodes) | 2,161 / 7 | 7,373 | 3.4 | 0.56 ms | 1.26 / 1.67 ms | 2.82 / 3.36 ms | batches |
| `stress-daw` live (32,191 nodes, culled to the window) | 154 / 4 | 1,230 | 8.0 | 0.19 ms | 0.54 / 0.81 ms | 0.58 / 0.85 ms | does not batch |

(Five interleaved rounds each, medians of the per-run percentiles.) A removed draw run saves about 1.0 us of `record` and `submit` on the first scene and 1.6 us on the second on this PC, and the batcher costs 0.2 to 0.6 ms, so on Windows the second scene gains only 0.04 to 0.05 ms (7 percent) from batching. On the Mac (M3 Pro) the same pass cost stress-daw 0.15 ms of paint (p95 0.065 to 0.215 ms) and `work` p95 rose 30 to 40 percent, so a draw call there is cheaper than the pass for scenes of that shape. The run length of 4 sits between the two scenes (3.4 and 8.0) and keeps stress-daw off on both machines; the Mac verifier can check the rule with `SCX_BATCH=on` and `off` on both scenes. `perf.json` says what each frame did: `paint.runsBefore`, `paint.runsAfter`, `paint.batched` (1 when the batcher ran, so its mean is the share of frames) and `paint.batchMs`. Not batching leaves a frame with its tree-order draw calls and the allocations they cost in the renderer (stress-daw 240 per frame instead of 197 in signals, 98 instead of 55 in live, the same as before M5).

**`--bench`.** Forced frames on the real window (Fifo, so vsync is in `present`), then one JSON object, the same stages and definitions as stress-daw's perf.json (D-46, D-58 A): `ms` has `frame`, `work` (frame minus acquire and present: layout, paint, damage, record, submit; no JS here), `layout`, `paint`, `damage`, `render`, `acquire`, `record`, `submit` and `present`, each with `count`, `p50`, `p95`, `p99`, `max` and `mean` in milliseconds (nearest rank). `paint` counts nodes visited, culled, emitted and skipped, glyphs, the draw runs before and after batching (`runsBefore`, `runsAfter`), whether the batcher ran (`batched`, 0 or 1) and its time (`batchMs`). `allocsPerFrame` counts `operator new` on the frame thread, over all frames and the first and last quarter (D-58 F), when the executable lists `engine/core/alloc/alloc_counter.cc` in its sources (`scx-bench-static` does; without it the field says `"counter":"none"`). `damage.lastFrame` is the damage of the last frame; `damage.mode` is the share of frames whose compare was `incremental`, `full` (the fallback) or `whole` (no kept frame); `damage.marked` and `damage.comparedItems` summarize the slots marked and the instances compared per frame; `damage.check` says whether the checking mode was on (then the times are not the engine's); `paint.batch` has the shares of frames whose batch was `reused`, `patched` or `rebuilt`; `ms.apply` is the time to write and apply the frame's edit (inside `frame` and `work`); `edit` has the `mode` (`none`, `touch`, `move`, `cold`), `count` and `targets`. The 5,000-node scene is `examples/bench-static`; `tools/e2e/bench.test.ts` checks `work` p95 < 2 ms on a release build, for the static scene and for `--bench-touch 64` (`--bench-move 64`, `--bench-cold` and the touch-every-node run are reported, no limit), and writes `artifacts/e2e/bench/`.

**The warm clock (D-59).** On a quiet Apple Silicon Mac the cores stay at a low clock through the short burst of a frame: the static scene's `work` p95 was about 2.8 ms and `--bench-touch 64` about 3.1 ms, against 0.3 to 1.3 ms when another core was busy. Raising the thread's priority (`QOS_CLASS_USER_INTERACTIVE`) and `THREAD_TIME_CONSTRAINT_POLICY` were measured and changed nothing; `os_workgroup` intervals are for audio threads only. So the 2 ms gate of D-57 P2 is measured at full clock: during `--bench` only, `scx::WarmClock` (`engine/core/include/scx/core/warm_clock.h`) starts one `std::thread` at the default priority that yields in a loop until the run ends, and the destructor joins it. The scheduler puts it on another core. Quiet-clock numbers (`--bench-clock quiet`) are reported with no limit. A shipped app never starts the helper: nothing outside `--bench` constructs a `WarmClock`. `scx-stress-daw` takes the same flag and reports the same `clock` field.

## Startup (D-42, D-55)

`run` starts `gpu::RendererStart` first, loads the font while the worker runs, creates the window hidden, joins the worker, builds the scene and draws the first frame, then shows the window. `SCX_TRACE_STARTUP=1` prints these marks, in order: `main`, `font_loaded`, `window_created`, `renderer_created`, `scene_built`, `loop_entered`, `first_frame_callback`, `frame_begin`, `layout_done`, `paint_done`, `acquire_begin`, `acquire_end`, `frame_acquired`, `submit_begin`, `gpu_submitted`, `present_begin`, `present_returned`, `show_begin`, `show_end`, `first_frame_done`. They split the span D-55 left unexplained, between `scene_built` and the first frame. The Mac measurement is a separate step.

## State, input, `--script`, `--trace` and `--at` (Phase 1 M4)

`AppSpec::view` may take `(const State&, Cx<State>&)`, as Rune's does. `cx.handler(fn)` turns a `void(State&)` into the value `Element::on_press` takes; `cx.after(ms, fn)` runs a function once the clock reaches the time (from a handler or `on_start`, never from `view`). After a handler changes state the runtime calls `view` again and the reconciler (`engine/tree/README.md`) writes only the difference. Windowed runs get pointer press and release on Win32 and Cocoa; scripts give the same input records.

| Flag | Meaning |
| --- | --- |
| `--script FILE` | Run a JSON script headless (below). Works with `--scene`, `--size`, `--scale`, `--at`, `--trace`, `--tree`, `--snap` and `--hit`, which then describe the state after the last step. |
| `--trace FILE` | One JSON line per input record, event record, view call, applied batch and drawn frame. Headless or windowed. |
| `--at MS` | Headless: move the virtual clock to MS milliseconds after the scene is mounted, running every timer due by then, before the script and any output. Windowed runs use the real clock and refuse `--at`. |

The clock (`scx/core/clock.h`) is virtual in headless runs: it moves only on `--at` and the script's `wait`. Windowed runs use the steady clock.

### The script

A JSON array of steps; each step is an object with a `step` field. Fields not listed are an error.

| Step | Fields |
| --- | --- |
| `pointer` | `action`: `down`, `up` or `tap`. The target: `key` (the centre of that node) or `x` and `y` (window points). Optional `expect_error`: text the step's failure must contain (the step then passes and the script goes on). |
| `wait` | `ms`: move the clock forward and run the timers that fall due. Or `idle`: `true`: run what is due now, until nothing is. |
| `snap` | `path`: render the current state to a PNG. |
| `tree` | `path`: write the tree dump. |
| `assert` | `key` plus one of `rect` (`x`, `y`, `width`, `height`, relative to the parent as the dump has it), `window_rect` (the same, in window points, transforms applied), `prop` with `equals` (a value as the dump writes it) or `text` (a text element's content). Optional `tolerance` for rects (default 0.001). |

Each step prints one JSON line on stdout; a failing step prints one line on stderr and the run exits 1. A script that cannot be read or does not parse exits 2 before anything runs.

### Failure list: the script runner

Written before the code (D-18). Each is a case in `tools/e2e/hello-script.test.ts` or `tools/e2e/reconcile.test.ts`.

| # | Failure | Exit | Message names |
| --- | --- | --- | --- |
| 12 | Script file missing, or malformed JSON (a trailing comma, a truncated file, text after the value) | 2 | `--script`, and the line and column |
| 13 | A step that is not an object, has no `step`, or an unknown `step`; an unknown field; a wrong type; a pointer step with neither `key` nor `x` and `y`, or both; an assert with no check or two; an unknown prop name | 2 | the step number and the field |
| 14 | `--at` that is not a whole number of milliseconds, or `--at` windowed | 2 | `--at` |
| 15 | A `key` no node has | 1 | the step and the key |
| 16 | A tap on a node that is culled (outside the window), clipped away, scaled to nothing or covered by another node | 1 | the step, the key, what is there instead |
| 17 | `wait` with `idle` that never goes idle (a timer that re-arms with no delay) | 1 | the step and the round limit (1000) |
| 18 | `assert` on a prop the node has not set, or a value that differs | 1 | the step, key, prop, and expected and actual |
| 19 | A refused batch or a failed view during a step | 1 | the step and the reason; `expect_error` turns it into a pass |
| 20 | `--trace` path that cannot be written | 2 | the path |
| 21 | `--script` with a windowed-only flag | 2 | both flags |

### One interpreter: `ScriptMachine` (Phase 2, M5)

The script is run by one state machine, `scx::script::ScriptMachine` (`scx/script_machine.h`, library `scx-script`, built for native and for WebAssembly). It knows nothing about a Driver, a window or JavaScript. It talks to a `ScriptHost` that gives it the document, the layout, the size, the clock and five actions: `input` (deliver the pointer records the step wrote), `wait` (move the clock and run what is due), `wait_idle`, `snap` and `write_tree`. `parse_script` turns the JSON into `ParsedScript` (the same parser and the same messages as before, failures 12 and 13).

`next()` runs steps until one cannot finish in the same call and returns `kPending` with the kind (`input`, `wait`, `idle`, `snap`). A host that can finish at once (the native headless runner, `DriverHost` in `script_run.cc`) just loops. A host that cannot (the browser: a `wait` runs JS timers, a `snap` waits for a GPU read-back that ends only after the page returns to its event loop) does the work in JS, then calls `resume()`, with an error text if the action failed. A step with `expect_error` is judged on `resume`. The WebAssembly exports are `scx_script_load`, `scx_script_next` and `scx_script_resume` (see engine/wasm/README.md).

The native windowed runner has no `--script` (failure 21 refuses it): a window gets real clicks, so it has no script to share. The same `examples/hello/tap.json` runs through the headless runner and the browser page with no edits.

### Service answers from a file (`--services FILE`)

A headless run calls no C++ service (`engine/services`): each call fails with the code `unavailable`, or is answered by the file. It is an object of services, each an object of methods, each one answer or a list of them: `{"test": {"echo": [{"arguments": ["a"], "answer": 1}, {"error": {"code": "no-disk", "message": "..."}}]}}`. The first entry whose `arguments` equal the call's is used, and one without `arguments` fits every call; a call that none fits fails with `no_fixture`. The answer comes before the clock next moves (`--at`, a script's `wait`), never inside the call. A file that is missing or wrong exits 2.

### Failure list: `--drive` and the planted bugs (tear T1, D-63)

Written before the code (D-18). Each is a case in `tools/e2e/drive.test.ts` (`[drive-...]`) or a step of `bun run test:tear:plant`.

`--drive` (headless, JS and C++ apps): after the scene is mounted (and `--at` applied) the runner reads one step per line from stdin and writes one JSON line per step to stdout, flushed before the next read. A step is an object of the `--script` format (the same `ScriptMachine` runs it, and `n` counts the lines that were steps), or one of two more: `{"step":"state"}` (tree hash, node, timer and listener counts, clock, next timer, error reports, whether a batch is pending, `check_invariants` in a debug build) and `{"step":"call","fn":"scxApp.name"}` (calls a global JS function, then drains and applies).

| # | Failure | Exit | Message names |
| --- | --- | --- | --- |
| 24 | `--drive` with `--script`, `--snap`, `--tree`, `--hit`, `--after-snap`, `--after-tree`, `--bench-updates` or a windowed-only flag [drive-flag-conflicts] | 2 | both flags |
| 25 | A line that is not JSON, is not an object, has no `step`, an unknown `step` or field, or a wrong type [drive-bad-line] | the run goes on; 1 at the end | an `error` line with the line number and the field |
| 26 | A step that fails (a key no node has, a tap on a covered node, an assert that differs) [drive-failed-step] | the run goes on; 1 at the end | an `error` line with the step number and the reason; the tree stays as the step left it |
| 27 | stdin ends: with no input, after the last line, in the middle of a line (no newline), with CRLF line ends, with blank lines [drive-eof] | 0 (1 when a step failed) | no output for no input; a last line without a newline is run; a blank line is skipped |
| 28 | A reply written after the next line was read, or not flushed [drive-reply-order] | n/a | each reply is flushed before the next read; a host that sends one line and waits gets one reply |
| 29 | `call` of a function that does not exist, throws, is not a function, or on a C++ app [drive-call] | the run goes on; 1 at the end | an `error` line with the report's message |
| 30 | `state` hides a pending batch or a due timer [drive-state-honest] | n/a | `pendingBatch`, `nextTimer` and `clock` say what is true: a timer due at the clock is reported, not run |
| 31 | `--drive` and `--script` differ for the same steps [drive-equals-script] | n/a | `tap.json` fed line by line: same step lines, same `--trace`, same tree |
| 32 | A very long line (over 16 MiB) or a line of NUL bytes [drive-long-line] | the run goes on; 1 at the end | an `error` line; memory stays bounded |
| 33 | `SCX_PLANT_BUG` set when the build has no planted bugs (`SCX_PLANTED_BUGS` off), or naming no plant [plant-env-refused] | 2 | `SCX_PLANT_BUG` and the plants there are |
| 34 | `SCX_PLANTED_BUGS` on in a release preset [plant-never-release] | lint 1; CMake configure fails | the preset; `tools/lint/build-flags.test.ts` has a case with a release preset that defines it |
| 35 | A plant that no rule catches [plant-caught] | `test:tear:plant` 1 | the plant's name |

### Failure list: the `snap` and `hit` drive steps, `handlers`, and `scx-gen` (tear T2, D-63)

Written before the code (D-18). Each is a case in `tools/e2e/drive.test.ts` (`[snap-...]`, `[hit-...]`) or `tools/e2e/gen.test.ts` (`[gen-...]`), or a rule of `tools/tear/props`.

New steps of `--drive` (headless):

- `{"step":"snap"}` with no `path`: draws the current tree offscreen as `--snap` does and replies `{"type":"snap","n":N,"sha256":"<64 hex>","size":[w,h],"damage":"whole|incremental|full","batch":"none|rebuilt|patched|reused","kept":bool,"drawn":bool}`. Optional fields: `cold` (forget the kept frame first, as `--bench-cold` does), `cull` (default true), `png` (also write a PNG there), `raw` (also write the raw RGBA bytes there) and `scene` (also write the scene file of the drawn frame there, see below). The hash is of the raw device pixels (RGBA8, row by row). The renderer is made on the first use and kept for the process (one adapter line).
- `{"step":"hit","x":..,"y":..}`: the topmost node at a point (what `--hit` prints), as `{"type":"hit","n":N,"x":..,"y":..,"key":..|null,"id":N|null}`.
- `{"step":"text-work"}` (Phase 3 M2): what texts have cost since the start, as `{"type":"text-work","n":N,"passes":..,"measures":..,"read":..,"misses":..,"hits":..,"evictions":..,"atlasResets":..}`. `passes` are the layout passes of Yoga, `measures` the sizes of texts it asked for, `read` the lookups that had to read a text, `misses` the lines and paragraphs that were shaped; the rest are the text cache's counters.
- `state` gains `"handlers"`: the size of the reconciler's handler table for a C++ app, null for a JS app.
- `{"step":"frame"}` (T5 part 3): one frame at the clock's time, as a window runs it, so the due timers run once. A `wait` runs passes until nothing is due and cannot show what one frame does. Reply: `{"type":"step","n":N,"step":"frame","ok":true}`.

| # | Failure | Exit | Message names |
| --- | --- | --- | --- |
| 36 | `snap` with a field it does not know, or a wrong type, or `cold` and `cull` that are not booleans [snap-bad-field] | the run goes on; 1 at the end | an `error` line with the field |
| 37 | `snap` with no GPU adapter (`SCX_GPU_ADAPTER=none`) [snap-no-adapter] | the run goes on; 1 at the end | an `error` line with the adapter message; the tree steps still work |
| 38 | The hash is of something other than the pixels (a stale buffer, a padded row, the PNG) [snap-hash-is-pixels] | n/a | a `raw` file written by the same step, hashed by the test with SHA-256 (`Bun.CryptoHasher`), equals the reply; the file has `w*h*4` bytes; two steps with no change in between give the same hash |
| 39 | The SHA-256 is wrong for some message length (padding) [sha256-vectors] | n/a | the hash of a `raw` file of 0, 1, 55, 56, 63, 64 and 65 bytes (a 1-pixel and 2-pixel viewport through `--size` cannot reach these, so the C++ function is also run by `scx-gen --sha256 FILE` over files of those sizes) equals `Bun.CryptoHasher` |
| 40 | `cold` does not forget the kept frame, so a full repaint reuses the old scene [snap-cold-honest] | n/a | after one drawn frame and an edit, `cold` replies `"damage":"whole"`, `"kept":false` and, with `SCX_BATCH=on`, `"batch":"rebuilt"`; a non-cold snap after an edit replies `"kept":true` and `"damage"` of incremental or full |
| 41 | The reply names a path that did not run (it reads the last frame's stats, not this one's) [snap-path-fresh] | n/a | a snap of an unchanged tree replies `"drawn":true` (a capture is always drawn), `"damage"` incremental, and with `SCX_BATCH=on` `"batch":"reused"`; a change of one fill replies `"patched"` |
| 42 | `cull:false` changes the bytes of a scene with nothing off the window, or does not apply [snap-cull] | n/a | for the hello scene `cull` true and false give the same hash; for a scene with a node far outside the window the `paint` counters differ and the hash is the same |
| 43 | The damage checking mode fails a frame and the reply says nothing [snap-check-error] | the run goes on; 1 at the end | an `error` line with the checking mode's message (the E2E uses the existing damage test's planted miss) and the kept frame is forgotten |
| 44 | A snapshot takes seconds because each one starts a device or reads back slowly [snap-cost] | n/a | `tools/tear/cost.ts` measures the first and the following snaps in one process (320x200) and writes them to `artifacts/tear/t2/cost.json`; the per-commit pixel case count is set from them |
| 45 | `hit` of a point that is not finite, or with a missing or non-number field [hit-bad-field] | the run goes on; 1 at the end | an `error` line with the field |
| 46 | `hit` and `--hit` disagree, or `hit` runs with the layout stale after an edit [hit-equals-flag] | n/a | the same point gives the same key and id as `--hit` on the same app; a step after an edit lays out first |
| 47 | Many snaps start many devices [snap-one-device] | n/a | stderr has exactly one adapter line after 20 snaps in one process, and the process keeps one renderer |
| 48 | A snap changes the state it reads (dirty marks spent, layout changed, a timer run) [snap-keeps-state] | n/a | `state` before and after a snap has the same tree hash, nodes, timers, listeners, clock and next timer |
| 49 | `state` hides a leftover handler table entry [state-handlers] | n/a | `handlers` is the reconciler's table size for a C++ app and null for a JS app |
| 50 | `scx-gen` with no spec, a spec that does not exist, is not JSON, has an unknown member, a node whose parent is not an earlier node, a Text with children, a style key no prop or shorthand has, a value of the wrong kind, an edit that names a node that is not there [gen-bad-spec] | 2 | `SCX_GEN_SPEC`, the path and the member or node |
| 51 | `scx-gen` reads a spec differently from `gen-app` (key order of a style object, a key written twice, a lone surrogate, a number past float32, a color as a number or a string, a shorthand with a flag `false`) [gen-reads-like-js] | n/a | for each, the tree of `scx-gen` equals the tree of `gen-app` on V8, ids stripped; the cases of T1 `[spec-transport]` and the style cases are in `gen.test.ts` |
| 52 | Every prop and shorthand of the schema has no way into `scx-gen` [gen-covers-schema] | n/a | `gen.test.ts` builds one spec per prop and per shorthand from `schema/generated` and runs it; a schema entry with no dispatch makes the case fail with its name |
| 53 | The edits of `scx-gen` run through something other than `Cx<State>`, a timer and the reconciler (a second path to the tree) [gen-uses-the-api] | n/a | `scx-gen` has no call of `Document` or `OpWriter`; an edit is a `cx.after` timer that changes the state; the `--trace` of a run has `view` and `batch` lines per edit |
| 54 | An edit timer fires twice, late, or not at all, so two states are one step [gen-edit-steps] | n/a | a `wait` of 1 ms runs exactly one edit; `state` after N waits shows N views |
| 55 | `scx-gen` leaves a node, timer or handler after every node is removed [gen-nothing-left] | n/a | `state` after removing all children has `nodes` 1... the root and the window's, `timers` 0 and `handlers` 0 |
| 56 | `scx-gen` under ASan or UBSan reports (a use after free when the reconciler drops a node) [gen-asan] | the test fails | `bun run test:asan` builds `scx-gen` and runs `gen.test.ts` |
| 57 | A planted C++ bug is not in the debug build, or is in a release build [plant-t2-built] | lint 1 | the plant names listed in `planted.h`; `SCX_PLANT_BUG` naming each one is accepted by `scx-app` and `scx-gen` in a debug build, refused in release (row 33), and `tools/lint/build-flags.test.ts` still holds |
| 58 | The sixty-fourth bit of a color or a u32 above 2^31 is read as negative in `scx-gen` [gen-u32] | n/a | the colors 0xffffffff and 0x80000000 and a u32 prop of 4294967295 give the same dump as `gen-app` |
| 59 | A text that is not valid UTF-8 after the host's JSON writer (a lone surrogate) makes `scx-gen` fail or differ [gen-text] | n/a | the host sends U+FFFD where JavaScript's own encoder would (rows 51 and 21 of tools/tear/README.md) |
| 60 | A spec of 30 nodes with 100 edits is slow in `scx-gen` [gen-cost] | n/a | `cost.ts` measures one `scx-gen` case (process, mount, edits, tree) and writes it with the others |
| 61 | `state` reports the JS entry count before the step's own work was counted, so an idle step looks like it entered JS (or the reverse) [drive-js-entries] | n/a | the `state` reply has `jsEntries`, read when the line is written, after the step's reply; `tools/e2e/drive.test.ts [drive-js-entries]` runs a wait with nothing due (delta 0) and a wait that runs one timer (delta at least 1). Taps are rows 79 and 80 |
| 62 | A C++ app (no JS) reports a made-up count [drive-js-entries-cpp] | n/a | `jsEntries` is `null` for a C++ app, as `handlers` is for a JS app |
| 63 | A planted bug that makes an idle wait enter JS is not seen [plant-idle-js] | n/a | the plant `idle-enters-js` (tools/tear/README.md, T3) makes the `idle-no-js` rule of `models/timers.tear.ts` fail |
| 79 | In a scripted or headless run, input that makes no event record pumps JS anyway, so a tap on nothing enters JS where a window enters it zero times [drive-js-entries] | n/a | a tap on nothing has a `jsEntries` delta of 0; `[idle-no-js]` of `models/input.tear.ts` counts a tap that makes no press record as an idle step |
| 80 | Skipping the pump loses work: records are dispatched and Solid is not flushed, or a committed batch or a requested frame waits for a step that never comes [drive-js-entries] | n/a | a tap on a Pressable has a `jsEntries` delta above 0, and the `state` right after it has a new tree hash and `pendingBatch` false |


### Failure list: the `scene` field of `snap` (reference renderer R0, D-64)

Written before the code (D-18). Each is a case in `tools/e2e/drive.test.ts` (`[scene-...]`), except row 84. The reader's own failures are rows R23, R28 to R30 of `tools/ref/README.md`.

`{"step":"snap","scene":PATH}` also writes the tree-order scene and the glyph atlas of the frame it has just drawn (the format is in `tools/ref/README.md`). The reply then has `"scene":{"rects":N,"glyphs":N,"runs":N}`, the counts paint reported for that frame.

| # | Case | Exit | The message names |
| --- | --- | --- | --- |
| 81 | The scene is not of the frame that was drawn: an older one of the two kept frames, or the batched one [scene-same-frame] | n/a | two snaps with a change between them give two files, each with the fill its own picture shows; the counts equal the reply's |
| 82 | An instance's bytes in the file are not the layout `schema/instance.json` states [scene-layout] | n/a | boxes, a shadow and glyphs painted from known props come back with each field right |
| 83 | The header's size, scale or clear color is not the frame's [scene-header] | n/a | the size equals the picture's; `--scale 1.5` and the app's background are in it |
| 84 | The atlas in the file is not the one the renderer uploaded [scene-atlas-version] | the run goes on; 1 at the end | an `error` line with both versions. No drive input can make them differ, so no case provokes it; every scene case passes only while they are equal |
| 85 | A snap without `scene` writes a file, or `scene` changes the picture [scene-on-demand] | n/a | no new file in the folder; both snaps have one hash |
| 86 | A scene path that cannot be written (a missing folder, a folder), or is not a text [scene-unwritable] | the run goes on; 1 at the end | an `error` line with the path or the field; no `.part` file is left |
| 87 | A failed snap leaves the scene of an earlier one at the path [scene-stale] | the run goes on; 1 at the end | no file is left |
| 88 | `scx-gen` cannot write a scene [scene-gen] | n/a | its snap writes one that the reader takes |

### Failure list: `reload-check`, the headless `DevWatch` and the reload plants (tear T4, D-63)

Written before the code (D-18). `--drive` with `--dev` takes one more step, `reload-check`: it does what the window's `--dev` deadline does, now, through the same function (`dev_poll`, `engine/scx/src/dev_reload.cc`, which `windowed_run.cc` and `headless_run.cc` both call). Reply: `{"type":"reload","n":N,"status":"unchanged|reloaded|kept|retry","bundleBytes":N}`; `bundleBytes` is the size of the bundle file the check looked at. `state` has one more field, `paint`. Each row is a case in `tools/e2e/drive.test.ts` (`[reload-...]`) or a part of `models/reload.tear.ts`.

| # | What can go wrong | Exit | Check |
|---|---|---|---|
| 64 | `reload-check` takes another path than the window's deadline (a copy that drifts) [reload-check-shared] | n/a | One `dev_poll`; a case reads `windowed_run.cc` and `headless_run.cc` and requires one definition and one call from each, and `dev.test.ts` still passes |
| 65 | `--dev` in a headless run reloads on its own, or never can: before T4 a headless `--dev` made no `DevWatch`, so it started the watchdog and nothing else [headless-dev-passive] | n/a | With `--drive --dev` a bundle write alone changes nothing; only a `reload-check` step reloads. Without `--drive`, a headless `--dev` is as before (watchdog only) |
| 66 | `reload-check` without `--dev`, or on a C++ app, or with a field [reload-needs-dev] | the run goes on; 1 at the end | an `error` line naming `--dev`; no state changes |
| 67 | `unchanged` hides a change, or a change is reported twice (the stamp is not accepted) [reload-unchanged] | n/a | no write: `unchanged` and equal `state`; one write: one `reloaded`, then `unchanged` |
| 68 | A bundle that is missing (or being replaced) is a failure or a reload [reload-retry] | n/a | `unchanged` while the file is missing (no stamp, as the window and `dev.test.ts [bundle-missing]`), nothing changed; the next check after the file is back reloads. `retry` is the loader failing to read a file that has a stamp, which no case can force on a file the test owns |
| 69 | A failed bundle (syntax error, top-level throw, cut file) changes A [reload-kept] | the failed bundle's report is on stderr, once; the run's exit status is not changed by it | `kept`, the tree hash, `nodes`, `timers`, `listeners`, `nextTimer`, `errors` and `clock` of `state` are those before; the stamp is accepted, so the next check says `unchanged` |
| 70 | After a reload the drive loop still points at the old document (its own copy of the environment), so later steps read freed memory or the old tree [reload-env-fresh] | n/a | after `reloaded`, `state`, `tree`, `hit`, `snap`, `wait` and a tap all act on the new document (the new tree's hash and ids; a tap reaches the new app's handler) |
| 71 | The frame renderer keeps a pointer to the old document (the real M6 bug: `RetainedPaint` wrote its paint marks into the freed document, one crash in four) [reload-paint-detached] | n/a | the `reload` reply's `paint` (read at each check; not a field of `state`, which a snap must not change) is `none` before any snapshot, `current` after one, `detached` right after a reload that came after one, and never `stale`; the next snapshot after a reload is whole (damage `whole`, kept false); under the plant `reload-keeps-paint-document` it is `stale` on every run that has a snapshot before a reload |
| 72 | The text engine keeps lines and glyphs made for the old tree's nodes [reload-text-reset] | n/a | the first snapshot after a reload equals a fresh process's snapshot of the same bundle (`dev.test.ts [first-frame-whole]` for the window; here the tree and the pixels hash) |
| 73 | `bundleBytes` is not the size the loader read (a stale stamp), so a half-written bundle is not proven half-written [reload-bytes] | n/a | a file of N bytes written directly gives `bundleBytes` N; a cut file is counted as the cut file |
| 74 | A looping bundle holds the run (JavaScriptCore has no watchdog, D-44) [reload-loop] | the run goes on | V8 with `SCX_WATCHDOG_MS=300`: `kept`, one report, A works; JavaScriptCore: skipped with that reason |
| 75 | A's timers or old runtime survive the reload (the session is not destroyed, or its count is carried) [reload-old-timers] | n/a | `state.timers` and `nextTimer` equal a fresh process of the new bundle; A's marker never appears (plants `reload-keeps-old-timers`, `reload-counts-old-timers`) |
| 76 | The pointer router keeps a press of A [reload-router] | n/a | a `down` before the reload and an `up` after it give the new app no press (plant `reload-keeps-router`) |
| 77 | A failed reload swaps the document anyway [reload-failed-keeps-document] | n/a | after `kept` the tree hash is A's (plant `failed-reload-drops-tree`) |
| 78 | A T4 plant is in a release build, or is not caught [plant-t4-built] | lint 1 | the six plant names are in `planted.h` and `check_environment`; `SCX_PLANTED_BUGS` is off in every release preset (row 34); `test:tear:plant` runs each one |
## JS apps: `scx::run(JsAppSpec, argc, argv)` (Phase 2, M2)

`scx/js_app.h` has the entry point of an app whose UI is a Solid bundle run on the engine's JS runtime. It is the same runner: the same flags, GPU-first start (D-42), frame loop, headless path, `--script`, `--trace`, `--at`, `--hit` and `--bench`, with a JS driver where a C++ app has the reconciler. It replaces `engine/js-app`.

```cpp
int main(int argc, char** argv) {
  return scx::run(scx::JsAppSpec{
      .name = "scx-cards-solid",
      .snap_size = {.width = 640, .height = 400},
      .background = scx::rgb(0x16181d),
      .fonts = {{.file = "Inter-Regular.ttf", .weight = 400}},
      .bundle = SCX_DEFAULT_BUNDLE_PATH,     // the default for --bundle
      .update_function = "scxApp.update",     // what --after-*, --update-after-* and --bench-updates call
  }, argc, argv);
}
```

`JsAppSpec::launch(scene)` returns the globals put in `scxLaunch` before the bundle runs. `engine/scx-app` is the generic host: `scx-app --bundle app.js`.

Flags a JS app adds (refused with a one-line message on a C++ app): `--bundle JS`, `--after-snap PNG`, `--after-tree JSON` (call the update function between two frames), `--update-after-ms N`, `--update-after-frames N` (windowed), `--bench-updates N`, `--cull on|off`, `--atlas-side PX`, `--bold-font` and `--dev` (starts the V8 watchdog, 5000 ms; `SCX_WATCHDOG_MS` sets it for any run, 0 turns it off).

Timers (`scx-runtime`) run on the runner's clock: the virtual one in a headless run, so `--at MS` and a script's `wait` run the JS timers due, and the real one in a window, where the earliest due time is the loop's `deadline()`. The frame order is in [engine/runtime/README.md](../runtime/README.md). `--log-frames` of a JS app adds `"jsEntries"` (entries into JS so far) to each line. A JS error is one JSON line on stderr and makes the exit status 1; the tree stays at the last good batch.

Input (Win32 clicks and script `tap`/`pointer` steps) is hit-tested, written to the engine event buffer and delivered to JS in one `dispatch` call per frame; `--trace` adds `event` and `dispatch` lines, and, since Phase 2 M4, a `batch` line (status, op counts by name, as the C++ reconciler's) for each batch JS wrote after the mount.

`examples/stress-daw` keeps its own `main` (its stall, rescale and `perf.json` options are not runner flags) and builds on `scx::JsApp`, the class `scx::run` uses underneath.

## `--dev`: reload on save (Phase 2 M6, D-61)

`scx-app --bundle app.js --dev` (what `scx dev` starts) polls the bundle's size and mtime every 100 ms on the main thread, on the loop's deadline, so a run without `--dev` has no timer and its idle CPU stays 0 (D-40). `--dev` also starts the V8 watchdog (JavaScriptCore has none).

On a change, `JsApp::reload(fresh)` stages a new runtime and Session on a new `Document` while the old ones stay whole, as Rune's `HotViewSlot` stages a view before it swaps:

- The bundle is unreadable (it is between the CLI's temp write and rename): nothing happens, and the host retries on its next poll.
- The new bundle throws at load, loops past the watchdog, or has its first batch refused: one error report, the old app, document and runtime stay, and the new stamp is accepted (a trace `reload` line says `kept`). The next save recovers.
- It loads: the old Session, then the old runtime, are destroyed (timers, event records and callbacks go with them), the runner swaps the document, `FontEngine::reset_text()` drops the glyph atlas and shaped lines, `FrameRenderer::set_document()` drops the retained scene, the pointer router is reset, and the next frame is a full draw. The window, the surface and the GPU device are kept: no second adapter or device is created. JS state is lost.

**Handoff hook** (`scx/reload_handoff.h`): `ReloadHandoff::save(const Document&)` returns `HandoffEntry{path, kind, bytes}` for the old tree and `restore(Document&, entries)` is called on the new tree, once per reload, between the load and the first frame. A node's path is its keys from the root joined by `/` (an unkeyed child is `#position`; `/`, `%`, `#` in a key are escaped as `%2F`, `%25`, `%23`). Phase 2 uses `make_empty_handoff()` (saves and restores nothing). `SCX_DEV_HANDOFF_PROBE=1` selects `make_probe_handoff()` (one entry per keyed node), which the E2E uses to prove the hook runs. Scroll offsets and animations use it from Phase 4, like Rune's `hot_state`.

Extra flags (windowed, need `--dev`; exit 2 "need --dev" otherwise): `--dev-parent PID` ends the host when that process is gone (checked on the same 100 ms deadline as the poll); `--dev-snaps DIR` writes `first.png`/`first.tree.json` and, for the first presented frame after reload N, `reload-N.png`/`reload-N.tree.json` (the E2E reads the tree to see the new label).

Trace lines (`--trace`): `{"type":"reload","status":"reloaded|kept","loadMs"}`, `{"type":"handoff","saved","restored"}`, and `{"type":"reload_presented","sinceWriteMs"}` (from the bundle's mtime to the presented frame); the frame line's `cause` is `reload`.
