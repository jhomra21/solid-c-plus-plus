# Phase 2 design: JS bridge, Solid packages, WASM

Status: accepted by the user, 2026-12-16; the answers are in D-61. Where D-61 differs from section 7 (Q3, Q4, Q5), D-61 wins. Written 2026-12-16 against master at 89341b1, after Phase 1 closed (D-60).
Sources: `docs/decisions.md` (D-01 to D-60), `plans/native-engine-plan.md`, `plans/phase-1-design.md`, `plans/phase-1-report.md`, `plans/spike-report.md`, the READMEs under `engine/`, `examples/`, `tools/`, `schema/` and `packages/solid/`, and the sources named below. No code was run or measured for this design.

## 1. Goal and exit criteria

**Goal (from the plan):** the production path from Solid to pixels on desktop and web.

**Deliverables (from the plan):** hardened decoder, schema code generation, Fast API reads, V8 snapshot of the bundled app, `scx-runtime` basics (timers, microtasks, `console`, `queueMicrotask`, `performance.now`), `@scx/solid`, `@scx/primitives` (`View`, `Text`, `Pressable`), `@scx/tokens`, `scx-wasm`, `scx dev` with reload on save.

**Exit criteria (from the plan):**

1. The same `hello.tsx` bundle yields the same tree dump on V8 and WASM, and PNGs within 0.5%.
2. WASM payload under 3 MB compressed.
3. Phase 0 performance numbers still hold.
4. A fuzzed op stream (1 million random batches) never crashes the decoder.

## 2. Inventory: what exists after Phases 0 and 1

| Deliverable | State | What exists | What is missing |
| --- | --- | --- | --- |
| Hardened decoder | Partly done | `engine/tree/src/decoder.cc`: 31 listed failures, each with a case in `tools/e2e/ops-replay.test.ts` through `scx-ops-replay`; all-or-nothing rollback; `SCX_DAMAGE_CHECK`. The TS writer's failure list is in `tools/e2e/solid-writer.test.ts`. | The fuzz run (criterion 4). No seeded fuzzer exists. A limit on pending chunks: I found none in `engine/tree` (a writer that flushes without COMMIT may grow memory without bound; unverified). Value checks on the JS side, so a bad app value throws in JS and does not cost the whole batch. The resync that `engine/js-host/include/scx/js_host/session.h` promises for Phase 2 (see Q5). |
| Schema code generation | Mostly done | `tools/schema/generate.ts` writes `engine/tree/include/scx/tree/schema.h`, `schema/generated/schema.ts`, `schema/generated/tree-dump.schema.json` and `engine/gpu/include/scx/gpu/instance.h`; `bun run schema:check` gates CI (D-35). | The TS `Style` type is written by hand (`packages/solid/src/style.ts`, with a compile-time check that it covers the schema). Prop ranges are not in the TS output's writer path. No token schema. No event or handler types. |
| Fast API reads | Not started | One read, `measure(id)`, as a plain host function (`engine/js-host/src/host_bridge.cc`); it goes through `std::function` and a `span<Value>`. No `CFunction` anywhere. WASM has `_scx_measure` as a direct export. | `hitTest`. The fast path on V8. `focused`, `selection`, `scrollOffset` and `caretRect` belong to Phases 3 and 4. |
| V8 snapshot of the bundled app | Built, then removed | D-47 built it, D-56 removed it with the code cache. The runtime/app bundle split it introduced remains (`packages/solid/bundle.ts`, `engine/js/include/scx/js/runtime_layer.h`). | Nothing. See P1. |
| `scx-runtime` basics | Partly done | `console` and `queueMicrotask` on any backend (`engine/js/include/scx/js/globals.h`); explicit microtask drain in the frame order (`Session::pump`). `scx::Clock`, `VirtualClock` and `SystemClock` in `engine/core/include/scx/core/clock.h`. The run loop already has `FrameHandler::deadline()` and `on_deadline()` (`engine/platform/include/scx/platform/run_loop.h`). | `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `performance.now`. No `engine/runtime` target. Infinite loops and the V8 fatal exit 133 are still only recorded (D-43, D-44). |
| `@scx/solid` | Mostly done | `packages/solid`: renderer, op writer, shadow tree, typed style, `bindLive`, `measure`, bundler with the runtime/app split. Twins equal their C++ twins on V8, JSC and WASM. | Events: `onDispatch` is a stub in both hosts (`host_bridge.cc`, `engine/wasm/web/wasm-host.ts`), the renderer never writes `LISTEN`, and no JSX prop takes a handler. The examples change state through `scxApp.toggle()` called by the host. `render()` takes no window options. No dispose-and-reload path. |
| `@scx/primitives` | Not started | Two intrinsics, `<view>` and `<text>` (`packages/solid/src/jsx-types.ts`). | `View`, `Text`, `Pressable`. |
| `@scx/tokens` | Not started | The hello colors and type sizes are constants in `examples/hello/main.cc` and again in `examples/rune-hello-solid/app.tsx`. | The package, and one source both languages read. |
| `scx-wasm` | Mostly done | `engine/wasm` (D-52): module, TS host, pages, 21 E2E cases in `tools/e2e/wasm.test.ts`, the `wasm` CI job. Trees equal native with ids stripped; render-target pixels equal native exactly; payload 0.67 MB brotli with `[payload]` already holding 3 MB. | Input: no pointer export, so the page cannot be clicked. No script runner on the web. No hello page built from primitives. `-Oz`, LTO and `--closure=1` were left for Phase 2 (D-52). |
| `scx dev` | Not started | `bun packages/solid/bundle.ts`, `bun run web:build`, `bun run web:serve`. | `packages/cli`, a generic host executable, watching, reload. Each Solid example still has its own `main`, options parser and app class (`examples/rune-hello-solid/app.cc` 262 lines, `examples/hello-solid/solid_app.cc` 205, `examples/stress-daw/stress.cc` 201); `scx::run` takes only `AppSpec<State>`. |

Two things the plan's Phase 2 list does not name but its exit criteria need: JS apps on `scx::run` with `--script` (criterion 1 needs the same scripted tap on V8 and on WASM), and events reaching JS (a `Pressable` cannot work without them).

## 3. Reconciling the plan with later decisions

Proposals. None is decided.

- **P1. Drop "V8 snapshot of the bundled app".** D-56 removed the snapshot and the code cache because startup did not change. Phase 2 builds none. The startup limit stays as D-55 defines it (small apps, median of 20, under 150 ms, no snapshot). The plan's build-system sentence about an in-tree snapshot tool is old text.
- **P2. `hello.tsx` is the Solid twin of `examples/hello`.** Today that is `examples/rune-hello-solid/app.tsx`. In M4 it moves to `examples/hello/app.tsx`, is rewritten with `View`, `Text`, `Pressable` and tokens, and its executable becomes `scx-hello-solid`. The current `examples/hello-solid` (the twin of `examples/cards`) becomes `examples/cards/app.tsx` and `scx-cards-solid`. This finishes the renaming Phase 1 did for the C++ side (D-57 P8).
- **P3. "Same tree dump on V8 and WASM" means ids included.** Both run the same JS writer, so ids must be equal. The comparison with the C++ twin keeps ids stripped (D-43). The dump is taken at three points: first frame, after a scripted tap, after a second tap.
- **P4. "PNGs within 0.5%" uses D-57's definition** (a pixel differs when a channel is off by more than 2 levels) and reads the engine's own render target, never the canvas (D-52). Today the count is 0, so the criterion also reports the exact count.
- **P5. "WASM payload under 3 MB compressed" is the brotli total of everything the hello page loads except fonts:** `scx.wasm`, `scx.js`, `runtime.js`, the app bundle and the page script. Gzip and raw are reported. Fonts are reported on their own line, because an app chooses its fonts. This is what `[payload]` measures today.
- **P6. "Phase 0 performance numbers still hold" is this list,** each under its current definition: frame limits on `work` (D-46); small-app startup under 150 ms (D-55); memory under 150 MB on Windows and 150 MB above a bare Metal window on the Mac (D-53); the 10,000-op batch under 1.5 ms; zero JS entries per idle frame with live-slot meters; the browser `work` p95 under 8.3 ms in Helium. Added from Phase 1: the 2 ms gates of D-59, and stress-daw `work` p95 within 10% of the Phase 1 build. Because machine speed drifts between sessions (D-59), "within 10%" is an interleaved A/B against a build of 89341b1, not against stored numbers.
- **P7. JavaScriptCore stays a comparison backend (D-44).** Everything new in the runtime is written against `scx::js::Runtime`, so JSC gets timers, events and reads, and every JS E2E file keeps running on both engines on the Mac. The fast path of P9 is V8 only; JSC uses the same function's plain path. No Phase 2 criterion is gated on JSC timing. One known difference stays pinned by `[microtasks-never-drain]`: promise reactions run one step earlier on JSC. Tree dumps are compared at frame boundaries, where both agree.
- **P8. The browser is Helium only (D-49).** Criteria 1 and 2 are checked in Helium on the Windows machine and in Helium on the Mac if it is installed there (unverified). Chrome stable, Safari, Firefox and a WebGL2 fallback stay open (D-09, D-52).
- **P9. Fast API is built behind `scx::js::Runtime`, for the two reads Phase 2 has,** and kept only if it measures (Q1). The other four reads in the plan's list arrive with their phases.
- **P10. `scx-runtime` in Phase 2 is `engine/runtime` with timers and `performance.now`.** `install_globals` moves there from `engine/js`. `fetch`, WebSocket and WebCrypto (D-17) stay with DAW adoption.
- **P11. `engine/js-app` folds into `engine/scx` as `JsAppSpec`.** The plan already shows `scx::run(JsAppSpec{...})`. One runner then gives every JS app the Phase 1 flags.
- **P12. No interned-string table in Phase 2.** The plan mentions one for repeated strings. Keys are sent once per node and there is no string-valued style prop yet, so nothing repeats. It waits for a measurement.
- **P13. Accessibility and motion props stay out of the TS API.** The plan's sample `Pressable` takes `role`, `label`, `checked` and `motion`. The schema has no accessibility props before Phase 5. `motion` is stored only in the C++ builder and ignored (D-57). The Phase 2 hello has neither; the types refuse them.
- **P14. The plan's testing package `@scx/testing` is not created in Phase 2.** It is not a Phase 2 deliverable. The one script interpreter of M5 serves all three runners.

## 4. Design in brief

**One runner for JS apps.** `engine/scx` gains `JsAppSpec` and `scx::run(JsAppSpec, argc, argv)`. It reuses the flag parser, startup order (GPU worker first, D-42), frame loop, headless path, `--script`, `--trace`, `--at`, `--hit` and `--bench` that `AppSpec<State>` has. A generic executable, `scx-app` (`engine/scx-app/main.cc`), takes `--bundle app.js` and is what `scx dev` launches. The Solid examples become one `main` each that calls `scx::run`.

**Frame order (plan section 2, now complete):** input records, hit-test, event buffer; one JS `dispatch` call; due timers; `__scx_frame`; microtask drain; apply; layout; paint; present. A frame with no events, no due timer and no pending work enters JS zero times.

**Events.** The engine already writes 5-word records into `tree::EventBuffer`. `buffers()` gains a fourth view, `events`. The host calls the `onDispatch` callback once per frame when records are waiting. `packages/solid/src/events.ts` reads the records between the read and write cursors, moves the read cursor, and calls handlers from a JS table keyed by node id. A handler prop (`onPress`) writes `LISTEN` and fills the table; destroying a node empties its entry. The id carries its generation, so a record for a destroyed node finds no entry and is counted as dropped. The same TS runs on the native host and the WASM host.

**Timers and `performance.now`.** A C++ timer queue in `engine/runtime` on `scx::Clock`: virtual in headless runs (it moves on `--at` and script `wait`), real in a window, where the earliest due time feeds `FrameHandler::deadline()`. In the browser the page keeps the browser's own timers; the E2E page installs a TS virtual clock so parity scripts do not depend on wall time.

**Reads.** `measure(id)` and `hitTest(x, y)` write into the scratch doubles and return a number. On V8 they may also register a fast variant (Q1).

**Packages.**
- `@scx/tokens`: `schema/tokens.json` generates `packages/tokens/src/generated.ts` and `engine/core/include/scx/core/tokens.h` (`scx::tok`). Phase 2 scope: the dark and light theme colors hello uses, `accent`, and the type scale entries as style fragments.
- `@scx/primitives`: `View`, `Text` and `Pressable` as thin Solid components over the intrinsics. `Pressable` takes `onPress` and `disabled`.
- `Style` is generated from `schema/props.json`, with ranges, so `props.ts` can refuse an out-of-range number where the app set it.

**WASM.** New exports `_scx_pointer(kind, x, y, time_ms)`, `_scx_events_ptr` and the script functions. The page forwards canvas pointer events. Size flags (`-Oz`, LTO, `--closure=1`) are tried one at a time and kept only when smaller and still exact against native.

**`scx dev`.** `packages/cli` (`@scx/cli`, bin `scx`): `scx bundle <entry> <out>` and `scx dev <entry> [--web]`. The CLI bundles, starts `scx-app --dev --bundle <out>`, watches the entry's directory tree, rebundles on save and writes the new bundle by temp file and rename. The host checks the bundle's size and modification time from its run-loop deadline (every 100 ms, on the main thread, no new thread) and reloads: it drops the timers, the event records, the JS runtime and the document, then builds fresh ones in the same window with the same GPU device. With `--web` the CLI serves `build/web` and the page polls a generation number.

## 5. Milestones

Each milestone is one worker, linted, verified on Windows and the Mac, and committed before the next (the D-26 rule). M1 depends on nothing. M2 to M7 are in order. Sizes are working days for one worker with review, an estimate.

Checks for every milestone: `bun run configure`, `bun run build`, `bun run lint` (exit 0), `bun run typecheck`, `bun run test:lint-rules`, `bun run test:e2e` on `win-debug` and `mac-debug`, the JS suites again on `mac-debug-jsc`, `bun run test:asan` when C++-only code changed, and `bun run configure wasm-release`, `bun run build wasm-release`, `bun run web:build`, `bun test tools/e2e/wasm.test.ts` when anything the module links changed.

Measurement rules for every number (D-58 A, D-59):
- State before and after, p50, p95, p99 and max, N fresh processes, A and B interleaved, the machine and the flags. Artifacts go to `artifacts/bench/phase-2/<milestone>/`.
- Frame gates are measured with `--bench-clock warm`. Quiet-clock numbers are reported beside them with no limit.
- On the Mac, hold `/tmp/quiet-mac.lock`, start each round only when the 1-minute load is under 3, and record the load in the artifact.
- Startup is the median of 20 warm launches, two interleaved rounds (`bun run bench:startup`).
- On Windows, timing comes from `perf.json` and the startup trace. PresentMon did not work when this was written (D-60); it works again since the restart of 2026-12-21.

### M1. Decoder fuzz and limits (2 to 3 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | The fuzzer only makes garbage, so every batch dies at the first word and the decoder's deep paths never run. | The report must show every `Reason` reached at least once, every opcode applied at least once, and an applied share between 20% and 80%. |
| 2 | A crash cannot be reproduced. | The run is a pure function of `--seed`. On a failure the tool writes the batch as an `scx-ops-replay` script plus the tree before it, and prints the seed and batch index. A test plants a known bad build flag (`--self-test-crash`) and checks the files appear. |
| 3 | The generator differs between OSes, so a Mac failure does not reproduce on Windows. | The generator is our own integer PRNG, with no `std::` distributions. The same seed gives the same final tree hash on Windows, the Mac and WASM. |
| 4 | "Never crashes" passes while the tree is silently corrupt. | After every rejected batch the tree-dump hash equals the hash before it. After every applied batch a new `Tree::check_invariants()` passes (links agree both ways, no cycle, live count matches, generations only rise). `SCX_DAMAGE_CHECK=1` is on. |
| 5 | A valid but extreme tree crashes layout or paint, not the decoder. | Every 1,000 batches the tool lays out and paints to a `Scene` with no GPU. |
| 6 | 32-bit arithmetic overflows (`offset + length`) only on wasm32. | The fuzzer is also built for `wasm-release` and runs 100,000 batches under Bun (`tools/web/node-run.ts`). |
| 7 | Memory errors that do not crash. | 100,000 batches under `bun run test:asan` on both OSes. |
| 8 | A writer flushes chunks forever without COMMIT and memory grows. | A new limit on pending chunk words (a schema constant in `ops.json`) with a new `Reason`; an `ops-replay` case and a fuzz mode that flushes without committing; peak memory is bounded. |
| 9 | The event buffer's `drain()` trusts words JS can write. | The same tool fuzzes `EventBuffer::drain` with random header and record words. |
| 10 | The run is too slow for CI and gets cut. | The 1 million run reports its wall time; if it exceeds 5 minutes on a CI runner, CI runs 100,000 per push and the full run is a required local step recorded in the report. |

**Builds:** `engine/headless/ops_fuzz.cc` (`scx-ops-fuzz --seed N --batches N --report file.json`), C++ only. Three generators mixed by the seed: random words; well-framed ops with random arguments; a model writer's valid batch with a few words changed, including chunks, lying headers and bad UTF-8. `Tree::check_invariants()`. The pending-chunk limit. `tools/e2e/fuzz.test.ts`.

**Artifact:** `artifacts/e2e/fuzz/report.json`: seed, batches, applied and rejected counts, a histogram by reason and by opcode, the final tree hash, wall time.

**Exit:** 1,000,000 batches on Windows and the Mac in release, with equal final hashes. This is criterion 4.

### M2. JS apps on `scx::run`, timers, JS limits (5 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | Moving the examples onto `scx::run` changes a tree, a picture or startup. | The existing twin suites pass unchanged in meaning (`rune-hello-solid.test.ts`, `hello-solid.test.ts`, `stress-daw.test.ts`, `text-cache.test.ts`, `clip-transform.test.ts`). Startup A/B against 89341b1: 20 launches, two rounds, both machines. |
| 2 | A timer callback clears itself, clears another, or sets a new timer while the queue is being run. | `tools/e2e/timers.test.ts` with fixtures run by `scx-js-run`: the order of calls is printed and compared with a list written from the HTML timer rules (due time, then creation order). |
| 3 | `setInterval(fn, 0)` or a timer that re-arms at 0 ms starves the frame. | Timers due at the start of the pass run; ones created during it wait for the next frame. A fixture checks frames are still drawn. |
| 4 | A timer exists, and the windowed loop sleeps forever. | A windowed run with one 50 ms timer that changes a fill: `--log-frames` shows the second frame between 50 and 150 ms. |
| 5 | No timer is pending, and the loop still wakes or enters JS. | The stress-daw live-slot run keeps zero JS entries per idle frame, and an idle hello uses no CPU over 10 s (the D-40 check). |
| 6 | A callback throws. | One `js_error` report, later timers still run. |
| 7 | Bad arguments: a string instead of a function, NaN or negative delay, a huge delay, an unknown id to `clearTimeout`. | One case each: a string is a `TypeError` (no eval), NaN and negatives are 0, delays clamp at 2^31 - 1 ms, an unknown id does nothing. |
| 8 | Timers fire after the runtime is gone, or during teardown. | A fixture sets timers and exits; ASan is not available for JS executables (D-57), so the check is a clean exit and the handle-after-dispose rule in `runtime.h`. |
| 9 | `performance.now` goes backwards, or differs from the clock the timers use. | A fixture reads it around a 10 ms timer on the virtual clock: exactly 10. On the real clock: non-decreasing over 10,000 reads. |
| 10 | Headless `--at` and script `wait` do not run JS timers. | `--at 500` with a 400 ms timer: the dump shows the changed prop. |
| 11 | JSC drains promise reactions earlier (D-44), so a timer and a promise interleave differently. | The fixtures compare state at frame boundaries only, and one fixture pins the known difference. |
| 12 | An infinite loop hangs the app (carried from D-43). | Depends on Q2. With the watchdog: `[infinite-loop]` ends in one report and the app keeps its last tree. |
| 13 | `new ArrayBuffer(2**45)` exits 133 (D-44). | `[huge-array-buffer]`: a catchable `RangeError`, or one JSON line and exit 70. Never 133. |

**Builds:** `JsAppSpec` and `scx::run(JsAppSpec, ...)` in `engine/scx`; `engine/js-app` removed (P11); `engine/scx-app`. `engine/runtime` (`scx-runtime`) with `install_globals`, the timer queue and `performance.now`, written against `scx::js::Runtime`. The timer deadline wired to `FrameHandler::deadline()`. An array-buffer allocator that refuses sizes above the heap limit (unverified: whether the exit 133 comes from the allocator path; the worker checks first). The watchdog if Q2 says so.

**Artifact:** `artifacts/e2e/timers/` (call-order logs, trees), `artifacts/bench/phase-2/m2/startup.md`.

### M3. Events to JS and reads (4 to 5 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | An event arrives for a node that was destroyed, or whose slot was reused. | A script taps a node that the previous handler removed: no handler runs, `eventsDropped` is 1 in the trace. |
| 2 | A handler destroys its own node, or the node of a later record in the same dispatch. | Fixture with two overlapping taps in one frame: the second is dropped, no throw. |
| 3 | The event buffer fills. | A script sends more than 1,024 pointer records in one frame: the dropped count is reported, the app keeps working. |
| 4 | JS writes bad cursors into the event header. | A fixture corrupts the header: the engine reports it and resets the buffer (the `drain()` check), no crash. Also covered by M1 item 9. |
| 5 | Memory growth on WASM detaches the events view. | `[memory-growth]` gains a tap after the growth. |
| 6 | A handler throws. | One report; other records in the same dispatch still run. |
| 7 | A handler is set, changed and removed: `LISTEN` masks drift from the JS table. | A fixture toggles `onPress` on and off; the tree dump's listen mask and the tap result agree at each step. |
| 8 | The press goes to the wrong node under a clip or transform. | The Phase 1 hit table (`hits.json`) run through a Solid twin with `onPress` on every node. |
| 9 | Native and scripted input take different paths. | The scripted tap and a real posted click (Win32) and CGEvent click (Cocoa) give the same tree, as in Phase 1 M4. |
| 10 | A read returns a stale rect. | `measure` and `hitTest` called inside a handler right after a write: they see the write (the bridge applies and lays out first). |
| 11 | The fast variant is called while ops are pending or layout is dirty, and must not allocate or enter JS. | The fast variant answers only when nothing is pending; otherwise V8 takes the plain function. A fixture calls each read 100,000 times in a hot loop, mixed with writes, and compares every answer with the plain path. |
| 12 | The fast signature disagrees with the pinned V8 (pointer compression, D-29). | The same 100,000-call comparison; a mismatch shows as wrong numbers. |
| 13 | A refused batch leaves JS ahead of the engine. | Depends on Q5. The existing `[rejected-batch]` and the `failing/bad-op.tsx` fixture are extended. |

**Builds:** the `events` view in `HostBridge::buffers()` and the dispatch call in `Session`; `packages/solid/src/events.ts`; handler props in the renderer (`onPress` first); `hitTest` on both hosts. `Runtime::make_fast_function` with a small closed set of signatures, implemented in `scx-js-v8` and falling back to the plain function in `scx-js-jsc` (Q1). Range checks in `props.ts` from the generated schema. `tools/bench/reads.ts`: 100,000 calls of each read per process.

**Artifact:** `artifacts/e2e/events/` (traces, trees), `artifacts/bench/phase-2/m3/reads.md` (plain against fast, ns per call, both machines).

Unverified: the shape of V8's Fast API in the pinned 16.0.141.13 headers (`v8-fast-api-calls.h`), in particular how a fast function declines a call. The worker reads the header before writing code.

### M4. `@scx/tokens`, `@scx/primitives`, `hello.tsx` (3 to 4 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | The C++ and TS token values drift. | Both are generated; `bun run schema:check` fails when either is stale. The hello twins' fills are compared in the tree dump. |
| 2 | A component wrapper adds or reorders nodes, so the Solid tree no longer equals the C++ twin. | `hello` Solid against `hello` C++: trees equal with ids stripped, pictures byte-equal on one machine, at 1x and 2x, both scenes. |
| 3 | The tap goes through `scxApp.toggle()` and not the real event path. | The Solid hello has no `scxApp`. `--script tap.json` (the Phase 1 script, unchanged) flips it: label "Lights on", knob x +16. The trace shows prop and text ops only. |
| 4 | Reactive props through a component lose fine-grained updates (a whole style is rewritten on each change). | The trace of the tap has at most the ops the C++ reconciler writes for the same change. |
| 5 | `Pressable` with `disabled` still fires. | Fixture and tap. |
| 6 | The packages bundle a second copy of Solid. | The app bundle's size is reported, and a fixture checks one `createSignal` identity across `@scx/solid` and `@scx/primitives`. |
| 7 | The generated `Style` type changes what compiles. | `bun run typecheck` over every example and fixture; `tools/e2e/schema.test.ts` gains a case with a prop added to a copy of the schema. |
| 8 | Startup grows because the runtime script grew. | Startup A/B against the M3 build. |

**Builds:** `schema/tokens.json`, `tools/schema/tokens.ts`; `packages/tokens`; `packages/primitives` (`View`, `Text`, `Pressable`); `Style` generated into `schema/generated/`; the runtime script includes both packages; `examples/hello/app.tsx` and `examples/cards/app.tsx` (P2); `examples/hello/main.cc` reads `scx::tok`.

**Artifact:** `artifacts/e2e/hello-solid/`: trees and PNGs for off, on, after tap, with the twin comparison.

### M5. WASM parity (4 to 5 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | The web runs a different script interpreter than native, and they drift. | One interpreter: the C++ steps in `engine/scx/src/script_run.cc` become a step machine that all three runners loop. The same `tap.json` file is the input everywhere. |
| 2 | A `snap` step needs a GPU readback, which is asynchronous on the web. | The step machine returns "capture pending"; the page continues after the mapping. `[png-exact]` for each snap. |
| 3 | Pointer coordinates are wrong at a devicePixelRatio that is not 1, or with a scrolled or offset canvas. | A real CDP mouse click at device ratios 1, 1.25 and 2 flips the switch; `[pixel-ratio]` gains the click. |
| 4 | The tree differs from V8's. | Criterion 1: dumps equal with ids, at first frame, after one tap, after two (P3). |
| 5 | The picture differs from V8's. | Render-target pixels compared with native `--snap` under D-57's rule; the count is reported and must be at most 0.5% (P4). |
| 6 | Browser timers make the run depend on wall time. | The E2E page uses the TS virtual clock; a script `wait 500` with a 400 ms timer gives the same dump as native `--at`. |
| 7 | A size flag breaks behavior (closure renames an export, `-Oz` changes float results). | Each flag is its own commit; after each, the whole `wasm.test.ts` passes, including exact pictures and the M1 fuzz hash. A flag that saves under 5% brotli is not kept. |
| 8 | Frame time in the browser regresses with events and timers in the path. | `bun run web:measure`, stress-daw, both variants, against the M4 module, interleaved. |
| 9 | The payload grows past the limit. | `[payload]` with the P5 definition, for the hello page and the stress-daw page. |
| 10 | The no-GPU CI job stops covering the new path. | `SCX_WASM_GPU=0`: the scripted tap and the three dumps run in Bun and headless Chrome with `?gpu=0`. |

**Builds:** `ScriptMachine` in `engine/scx`; exports `_scx_pointer`, `_scx_events_ptr`, `_scx_script_load`, `_scx_script_next`; pointer forwarding in `engine/wasm/web/main.ts`; `events` and `hitTest` in `wasm-host.ts`; the hello page; the virtual clock for the E2E page; the size flags.

**Artifact:** `artifacts/e2e/wasm/report.json` (trees, pixel counts, payload table), `artifacts/bench/phase-2/m5/web-measure.md`.

**Exit:** criteria 1 and 2.

### M6. `scx dev` and `scx bundle` (3 to 4 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | E2E check |
| --- | --- | --- |
| 1 | The host reads a half-written bundle. | The CLI writes by temp file and rename. A test rewrites the bundle 200 times in a loop while the host runs: every reload evaluates, no syntax error is reported. |
| 2 | One save triggers two reloads, or an editor's rename-on-save breaks the watch. | The test saves by write and by rename; the trace shows one reload per save. |
| 3 | The saved file does not compile. | The CLI prints the Babel or Bun error, the host keeps the last app running, and the next good save reloads. |
| 4 | The new bundle throws at load. | One report, the window stays open and empty, the next save recovers. |
| 5 | Each reload leaks the old runtime, document or glyph data. | 50 reloads of hello: the private working set (Windows) and footprint (Mac) after reload 50 are within 5 MB of after reload 5. |
| 6 | Old timers or old event records fire into the new runtime. | A fixture arms a 100 ms interval and is reloaded into a version with none: no call after the reload. |
| 7 | The old script loops forever, so the main thread never checks for the new bundle. | Depends on Q2: with the watchdog the loop ends and the next save reloads. |
| 8 | A reload costs a GPU restart. | The trace shows no adapter or device mark after the first; reload time (save to presented frame) is reported, median of 20. |
| 9 | The dev checks cost something in a shipped app. | Without `--dev` the handler has no deadline: the idle-CPU check of D-40 still reads 0. |
| 10 | The web page reloads into a stale cached module. | The dev server sends `Cache-Control: no-store`; a test edits the label and reads the new text from the tree dump in Helium. |
| 11 | The CLI leaves the host running after Ctrl+C, or the host outlives a crashed CLI. | The test kills the CLI and checks the host exits (the host watches its parent's process id from the same deadline). |

**Builds:** `packages/cli` (`scx bundle`, `scx dev`, `scx dev --web`); `--dev` in `scx::run(JsAppSpec)`; `JsApp::reload()`; the generation endpoint in `tools/web/serve.ts`; `tools/e2e/dev.test.ts`.

**Artifact:** `artifacts/e2e/dev/`: a trace per case, the before and after PNG of an edited label, the memory series, reload times.

Open point, to check in M6: how the watcher learns the bundle's input files. If `Bun.build` does not list its inputs, the CLI watches the entry's directory and the `packages/` sources.

### M7. Performance check and the Phase 2 report (2 to 3 days)

**Ways it can go wrong, and the check for each:**

| # | Failure | Check |
| --- | --- | --- |
| 1 | A number is compared with a stored figure from another session. | Every "still holds" row is an interleaved A/B against a build of 89341b1 in a second build directory. |
| 2 | The Mac runs on a busy machine, or on the quiet clock. | The quiet-machine rule above; `perf.json` `clock` is `warm` in every gated run. |
| 3 | Events or timers add work to every frame. | stress-daw, both variants: `work` p50/p95/p99, JS time p95, JS entries per idle frame (must be 0), allocations per frame flat (rule F). |
| 4 | Startup grew with the larger runtime script. | `bun run bench:startup`, the two small apps, both machines: under 150 ms, and the difference from 89341b1 reported. |
| 5 | Memory grew. | Windows private working set under the stress scene; `bun run bench:mem-limit` on the Mac. |
| 6 | The decoder slowed with the new limit and checks. | The 10,000-op batch, median of 50, both machines. |
| 7 | The Phase 1 paint gates moved. | `tools/e2e/bench.test.ts` on release: static and `--bench-touch 64` under 2 ms `work` p95. |

**Builds:** nothing new unless a row fails. `plans/phase-2-report.md` in the format of `plans/phase-1-report.md`: every criterion with its number and its source. The plan's old text is corrected (snapshot tool, D3D12, SwiftShader).

**Artifact:** `artifacts/bench/phase-2/m7/` and the report.

**Exit:** criterion 3, and the report for the user to accept.

## 6. Carried risks

**In Phase 2:**

| Risk | Where | Why now |
| --- | --- | --- |
| Infinite loop and the V8 fatal exit 133 (D-43, D-44) | M2 | Phase 1 deferred them to Phase 2. `scx dev` makes a loop on save likely. |
| `Session`'s promised resync after a refused batch | M3 | The comment in `session.h` names Phase 2. Q5 decides its form. |
| `-Oz`, LTO, `--closure=1` (D-52) | M5 | Deferred to Phase 2. The payload is already 0.67 MB, so they are kept only when they pay. |
| Thin startup margin on Windows (about 138 ms of 150) | M2, M4, M7 | The runtime script grows with timers, events, tokens and primitives. Measured at each. |
| Event buffer read by JS for the first time | M3 | Phase 1 verified it from C++ only. |
| `babel-preset-solid` 2.0.0-rc.2 (D-43) | M4 | Check npm for a final 2.0 preset before the packages are written; a version change is its own commit with the twin suites. |

**Waiting:**

| Risk | Until | Why |
| --- | --- | --- |
| Browsers other than Helium, WebGL2 fallback (D-09, D-52) | A user decision | D-49 allows only Helium. |
| Private JSC API for unhandled rejections (D-44) | JSC is shipped, if ever | An E2E case fails if macOS removes it. |
| V8 sandbox off (D-29) | Before untrusted code | `scx dev` runs only the developer's own code. |
| Chrome DevTools attach (V8 inspector) | Later: D-44 says Phase 3, the plan's shell table Phase 6 | `scx dev` in Phase 2 reports errors on stderr only. |
| State-preserving hot reload | After Q3 | Phase 2 reloads the whole app. |
| CPU-drawn first frame (D-41), paint reuse for unchanged subtrees (D-59), `record` and `submit` p95 rise, M2's extra 6 to 7 MB on Metal, Win32 resize and capture loss, Cocoa at 1x, PresentMon, Intel iGPUs | Unchanged from D-60 | Phase 2 touches none of them. |

## 7. Open questions

**Q1. Fast API reads (D-11 says to use them).**
- A. Build the fast variant for `measure` and `hitTest` in M3, behind `Runtime::make_fast_function`, and keep it only if `tools/bench/reads.ts` shows at least a 2x lower cost per call on both machines. If it does not, remove it and record the numbers, as D-56 did for the snapshot. **Recommended.** The bridge interface is being settled in this phase, and the snapshot showed that a planned speedup needs its own measurement.
- B. Build it and keep it regardless, as the plan says.
- C. Plain host functions now. Fast API waits for the first hot caller (`VirtualList`, Phase 4).

**Q2. A watchdog for JS that never returns.** D-58 rule H requires a decision for a new thread.
- A. One watchdog thread in `scx-js-v8`, started only with `--dev` and in E2E runs. It calls `TerminateExecution` when one JS entry runs longer than a limit (default 5 s), which turns the loop into one error report. JSC keeps its footprint watchdog only. Shipped apps start no thread. **Recommended.** It is what makes reload-on-save survive a bad save, and it adds nothing to release builds.
- B. The same thread in every build, release included.
- C. No watchdog in Phase 2; a hung dev app is closed by hand. The render thread of Phase 4 revisits it.

**Q3. What "reload on save" does.**
- A. A full reload: new JS runtime and document, same window and GPU device. App state is lost. **Recommended.** One code path, no module system in the engine, and reload is expected to be far under a second because the GPU stays up (to be measured in M6).
- B. State-preserving hot module replacement. It needs a module graph at run time and Solid's refresh transform.
- C. Restart the whole process on save. Simplest, but every save pays the GPU startup (about 110 ms on Windows) and the window flickers.

**Q4. The TS style vocabulary.** The plan's sample uses shorthands (`flex: 1`, `center: true`, `size: [38, 22]`, `font: tok.type.title`). Today `Style` has exactly the schema's names.
- A. Schema names only, plus token fragments that spread (`{ ...type.title, textColor: tok.text }`). No expansion at run time. **Recommended.** Styles keep costing one table lookup per prop, and there is one vocabulary to document. Shorthands can be added later without breaking this.
- B. The plan's shorthands, expanded in JS by `@scx/primitives` on every style write.
- C. Shorthands added to `schema/props.json` as real props, expanded in the decoder, so C++ and TS share them.

**Q5. A batch the engine refuses.** After it, JS is ahead of the engine tree.
- A. Stop bad values in JS: `props.ts` checks kind and range from the generated schema and throws where the app set the prop, so the batch stays valid. An engine refusal then means a bug in our writer: it is reported, the last good tree stays on screen, the app is marked broken, and `scx dev` reloads on the next save. **Recommended.** It fixes the likely case (an app passes `NaN`) at its source and adds no recovery path with its own failure list.
- B. Resync: on a refusal the renderer re-emits the whole tree from its shadow tree, once.
- C. Leave it as today: report and carry on, with JS and the engine out of step.

## 8. Rework needed first

1. **Solid example scaffolding.** Three examples and the fixtures each have their own `main`, options parser and app class around `JsApp`. M2 replaces them with `scx::run(JsAppSpec)`.
2. **The script runner is called once, start to end.** `engine/scx/src/script_run.cc` (199 lines) already takes a `FrameSink` and a `ScriptEnv`. M5 turns it into a step machine so the web can wait for a capture. Unverified how much of it assumes `AppSpec<State>`; M2 finds out when JS apps first use `--script`.
3. **Host functions.** `HostBridge` binds every function as `std::function` over `span<Value>`. Reads need a typed path (Q1), and `onDispatch` is a stub on both hosts.
4. **`engine/js/globals` moves to `engine/runtime`** (P10), so the runtime's globals have one home.
5. **WASM exports** have no input, no events and no script functions. The page changes state by calling `scxApp.toggle()` (`engine/wasm/web/runner.ts`); that goes when the tap is real.
6. **`Style` by hand.** `packages/solid/src/style.ts` becomes generated output; the compile-time coverage check goes with it.
7. **Small text drift to fix on the way:** `packages/solid/src/host.ts` says the scratch holds eight doubles and the bridge has 16 (`kScratchDoubles`); `engine/js-app/README.md` says "a V8 runtime" for a backend-neutral class.
8. **Workspace.** `package.json` already has `packages/*`. `tsconfig.json`, Oxlint and `bun run typecheck` must cover the three new packages from their first commit.

Not verified by this design: the pending-chunk limit (M1 item 8); the V8 Fast API's exact form in the pinned headers (M3); the cause of exit 133 (M2); whether `Bun.build` reports its input files (M6); whether Helium is installed on the Mac (P8); whether a stable `babel-preset-solid` 2.0 exists today.
