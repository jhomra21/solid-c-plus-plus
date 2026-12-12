# M3b: V8 against JavaScriptCore on macOS

Measured on one Mac (Apple M3 Pro, 18 GB, macOS 27.2, AppleClang 21), release builds (`mac-release` = V8, `mac-release-jsc` = JavaScriptCore), commit `c71dbd1` plus the uncommitted bench work of this branch. The machine was not idle: a Simulator app and a node process used 100%+ CPU of one core throughout, so every "machine busier than 15%" warning in the result files is true. Differences under about 10% are not claims. MB are MiB, as in the harness.

Raw results: `artifacts/bench/m3b/` (sizes, startup, JS frame percentiles) and `artifacts/bench/mac-*/result.{json,md}` (harness runs). Commands: `bun run bench:startup -- --exe <exe> --runs 20`, `bun run bench:js-frames -- --exe <exe> --repeats 5 --updates 1000`, `bun run bench -- --exe <exe> --runs 5 --title-bar 32 ...`.

## Decision rule (plan, Phase 0)

"V8 stays if its p95 JS time is no more than 15% worse than JSC and it meets the startup and memory limits. If JSC wins on p99 frame time, startup and memory together, stop and ask the user."

**Outcome: V8 stays. The user is not asked.**

- p95 JS time: V8 is *better* than JSC, not worse (rune-hello-solid 23.2 vs 43.6 us, hello-solid 19.3 vs 51.5 us), so the 15% test passes.
- JSC wins startup only. It does not win p99 (rune-hello-solid V8 77.0 vs JSC 83.7 us; hello-solid V8 69.2 vs JSC 138.1 us) or memory (V8 34.8 vs JSC 35.9 MB; 39.8 vs 40.6 MB, inside the noise but not in JSC's favour). The "all three together" condition is not met.
- Limits: start to first frame is under 150 ms with a V8 snapshot (plan line 218). There is no snapshot yet. V8's median here is 143.7 ms (hello-solid) and 150.6 ms (rune-hello-solid), so it is at the line and **not proven under it for rune-hello-solid**. 34 ms of V8's time is before `main` (loading a 44 MB binary), which a snapshot does not remove. Memory limit (under 150 MB with the stress scene open): the stress scene does not exist yet; the hello scenes read 35 to 40 MB at 8 s. The startup peak is 215 to 225 MB for both engines and for the C++ twin, so it is the GPU stack, not the engine.

What would change this: if the 150 ms limit turns out to bind, JSC saves about 17 ms (rune-hello-solid) and 17 ms (hello-solid), nearly all of it in `pre_main` (binary load: 34 vs 9 ms). A V8 snapshot or a smaller V8 would be cheaper to try first. That is a decision for the parent; nothing here asks for a change.

## Binary size

| Executable | V8 as built | V8 stripped | JSC as built | JSC stripped |
| --- | --- | --- | --- | --- |
| scx-hello-solid | 60.07 MB | 44.05 MB | 12.26 MB | 8.97 MB |
| scx-rune-hello-solid | 60.08 MB | 44.06 MB | 12.28 MB | 8.99 MB |
| scx-rune-hello (C++ twin, no JS) | 12.11 MB | 8.88 MB | 12.11 MB | 8.88 MB |

Stripped is `strip -x`. The JS bundle is 84 KB in both. JavaScriptCore is a system framework (`/System/Library/Frameworks/JavaScriptCore.framework`), so it adds nothing to the app's download or disk size, and it is loaded from the dyld shared cache. V8 adds about 35 MB stripped. Rune's `hello-perf` is 42.1 MB as built and 34.4 MB stripped.

## Startup (SCX_TRACE_STARTUP, median of 20 warm launches, `--frames 1`, milliseconds from process creation)

| Mark | rune-hello-solid V8 | rune-hello-solid JSC | hello-solid V8 | hello-solid JSC |
| --- | --- | --- | --- | --- |
| before `main` | 34.5 | 9.3 | 31.8 | 8.6 |
| engine init to context created | 1.3 (v8_init_start to v8_context_created) | 2.2 (jsc_init_start to jsc_context_created) | n/a | n/a |
| bundle evaluated | 3.7 (js_bundle_eval_start to done) | 4.8 | 3.7 (js_bundle_read to js_app_ready) | 5.3 |
| window created | 107.7 | 88.0 | 103.3 | 82.8 |
| first frame done | **150.6** (136.3 to 175.0) | **134.1** (108.5 to 155.3) | **143.7** (138.9 to 153.1) | **126.5** (116.5 to 140.9) |
| cold first run | 158.0 | 114.7 | 165.3 | 335.5 (one outlier) |

JSC's engine and bundle steps are slower by 1 to 1.5 ms (JSC's init is its own cost, V8 has no snapshot either); its advantage is all in the executable load.

## Memory (phys_footprint 8 s after start, median of 5; peak is ri_lifetime_max_phys_footprint)

| App | V8 | JSC |
| --- | --- | --- |
| rune-hello-solid, 8 s | 34.8 MB (34.5 to 35.1) | 35.9 MB (35.8 to 36.1) |
| rune-hello-solid, peak | 219.3 MB | 219.9 MB |
| hello-solid, 8 s | 39.8 MB (39.7 to 40.0) | 40.6 MB (40.6) |
| hello-solid, peak | 224.3 MB | 225.5 MB |
| idle CPU, ms per second over 10 s (rune-hello-solid) | 0.01 | 0.13 |

## JS time per frame (N = 1000 `scxApp.toggle()`/`update()` calls, one per frame, headless; 5 runs pooled, microseconds)

The JS part is the time inside the engine for that frame: the call, the frame hook and the microtask drain.

| App / engine | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- |
| rune-hello-solid V8 | 5.7 | 23.2 | 77.0 | 610.2 |
| rune-hello-solid JSC | 29.6 | 43.6 | 83.7 | 918.0 |
| hello-solid V8 | 4.9 | 19.3 | 69.2 | 445.8 |
| hello-solid JSC | 29.0 | 51.5 | 138.1 | 768.7 |

JSC's floor is about 25 us higher for one call: protecting and unprotecting values and the C API's lock and unlock around each call and microtask drain. Whole frame p95 is 105 to 134 us (JSC) against 125 us (V8), dominated by layout and GPU work, so the JS difference is not visible there. The tail (p99, max) is the first frames' tier-up on both engines and run-to-run noise (one JSC run had p95 127 us).

## Devtools quality

**V8: Chrome DevTools through the V8 inspector protocol.** The inspector protocol is V8's own debugging interface and Chrome DevTools speaks it directly ([V8 docs: Debugging over the V8 Inspector Protocol](https://v8.dev/docs/inspector)). The pinned V8 build contains it (`v8-inspector.h` ships in its include folder and the library has 2,886 `v8_inspector` symbols), but **our host does not serve it yet**: connecting Chrome needs a WebSocket and `/json` endpoint, a `V8Inspector` session wired to the runtime, and a pause loop that keeps the single-threaded frame loop responsive while stopped at a breakpoint. That is the Phase 3 "attach Chrome DevTools with working breakpoints and source maps" work. Quality when built: the best of the two for our case: full Sources panel, breakpoints, source maps (the bundle is built by our own bundler, so source maps are ours to emit), heap and CPU profiler, and the same tool as the browser build.

**JSC: Safari Web Inspector.** A `JSContext`/`JSGlobalContext` can be inspected by Safari's Develop menu after `JSGlobalContextSetInspectable(ctx, true)` (macOS 13.3+, iOS 16.4+, default false) ([JSContextRef.h](https://github.com/WebKit/WebKit/blob/main/Source/JavaScriptCore/API/JSContextRef.h); [WebKit: Enabling the Inspection of Web Content in Apps](https://webkit.org/blog/13936/enabling-the-inspection-of-web-content-in-apps/)). No server is needed: Safari finds the context through the system's remote inspector. Our host calls it when `SCX_INSPECTABLE=1` or `scx-js-run --inspectable` is set; `scx-js-run --info` prints `inspectable` and the call is read back with `JSGlobalContextIsInspectable`. **Not verified by eye here: attaching Safari to a running scx app was not done in this session** (a GUI step), so reachability from our host is "the documented call is made and reads back true", not "I saw the Sources tab". Quality: debugger with breakpoints, console, timelines and heap snapshots, on macOS only (no Windows), and a different tool from the browser build's Chrome DevTools, so a developer would learn two. Source maps work in Web Inspector.

Verdict: V8's inspector is more work to reach (a host server) but is the cross-platform one the plan already names; JSC's is reachable today on Mac with one call but cannot serve Windows.

## Windows and the shipped engine

Nothing in this comparison changes Windows: JSC is Apple-only, `SCX_JS_BACKEND` defaults to `v8`, and the Windows build never touches `engine/js-jsc`.
