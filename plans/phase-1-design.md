# Phase 1 design: core engine and headless

Status: accepted; the user's answers to the proposals and open questions are in D-57. Written 2026-12-13 against master after Phase 0 closed (D-56).
This design assumes the V8 startup snapshot is already removed (D-56). Phase 1 work branches after that removal lands.

## 1. Goal and exit criteria

**Goal (from the plan):** a correct retained tree that renders without a window.

**Deliverables (from the plan):** `scx-core`, `scx-tree`, `scx-layout`, `scx-gpu` (fills, borders, radii, shadows, gradients, clips, opacity, transforms, damage tracking), `scx-headless` with Rune's flags (`--snap`, `--scene`, `--size`, `--scale`, `--at`, `--tree`, `--script`, `--trace`, `--list-scenes`), the C++ builder API, and `examples/hello`.

**Exit criteria (from the plan):**

1. `hello --snap` is byte-identical across 10 runs on one machine, and within a 0.5% pixel difference across CI machines.
2. `--tree` output is stable and schema-validated.
3. A scripted tap flips the switch and the knob moves 16 points.
4. A 5,000-node static tree paints in under 2 ms p95.
5. No leaks under ASan in the E2E suite.

Phase 1 is C++ only. It adds no JS features. The Solid examples and the WASM build must keep passing, because new props reach them through the generated schema.

**Proposals for the user.** None of these is decided.

- **P1. Define "0.5% pixel difference".** A pixel differs when any channel is off by more than 2 levels (the tolerance D-40 used against Rune). At most 0.5% of pixels may differ from the stored golden. See Q5.
- **P2. Define "paints in under 2 ms".** Use `work` without JS (apply, layout, paint, record, submit), as D-46 does, on a forced redraw of a release build, windowed, on both development machines. The bench must force frames, because a static tree draws none (D-40).
- **P3. Narrow criterion 5** (see Q6) **and "damage tracking"** (see Q2).
- **P5. Keep layout inside `scx-tree`.** D-35 already says so. The plan's `scx-layout` line is older text.
- **P6. Add a criterion: nothing from Phase 0 regresses.** Every existing E2E suite passes, the Solid twins still equal their C++ twins, the WASM tree dumps still equal native, and stress-daw `work` p95 stays within 10% of the D-50 numbers.
- **P7. Add a criterion: one script, two OSes.** The same `--script` file gives the same tree dump (ids included) on Windows and the Mac.
- **P8. `examples/hello` is `rune-hello` rebuilt on `scx::run`.** `hello-window` and `hello-tree` are removed in M5 once the new suites cover their checks.

## 2. Design in brief

**One runner.** A new `engine/scx` target holds `scx::run(AppSpec<State>, argc, argv)` and `scx/scx.h`. It owns flag parsing, startup order (GPU worker first, D-42), the frame loop, and the headless path.

**State and view, as in Rune.** `view(const State&, Cx<State>&)` returns an `El`. The runtime keeps the last `El` tree with its node ids. After a handler changes state, it calls `view` again and diffs the two trees. The diff writes ops through `OpWriter`, so the tree still has one mutation path (D-08, D-12). Children match by `key` first, then by position and type. Only changed props produce ops. Handlers live in a side table keyed by node id. The tree only gets `LISTEN`.

**One event path.** Input comes from the OS or from a script. Either way it is hit-tested and appended to the event buffer as (node id, kind, point). The C++ runtime reads the records and calls handlers. In Phase 2 the JS host reads the same records. This is the first real use of the event buffer.

**Hit-test.** Topmost node in paint order whose box contains the point, after transforms and inside every ancestor clip. Rounded corners are ignored in Phase 1.

**One instance format.** `RectInstance` grows into a single fixed-size instance, in the style of Rune's `rune-paint` instance: rect, per-corner radii, fill (solid or two-stop linear gradient), border width and color, clip rect with radius, opacity. A shadow is a second instance drawn before its box, blurred analytically in the fragment shader. No offscreen pass is added. Glyph instances gain clip and opacity. The WGSL constants and the C++ struct are generated from one source.

**Clips and culling.** A clip is a prop on a node (`clip: true`), applied to its subtree. Paint passes the intersected clip down. The cached subtree bounds (D-50) are cut by the clip, so a clipped subtree culls as its clip, not as its overflow.

**Virtual clock.** `scx-core` gets a clock interface. Headless runs use a virtual clock that only moves on `--at` or a script `wait` step. Windowed runs use the real one.

**Script format.** JSON steps, as plan section 6 says. The Phase 1 subset is `pointer` (down, up, tap at a `key`), `wait`, `snap`, `tree`, and `assert` (a rect or prop of a `key`). Other steps arrive with their phases.

**Trace.** `--trace run.jsonl` writes one line per input record, event record, applied batch and frame.

## 3. Milestones

Each milestone is one worker, linted, verified on Windows and the Mac, and committed before the next (the D-26 rule). The order is M1 to M5, each depending on the one before.

### M1. Runner and headless shell

- **Builds:** `engine/scx` with `scx::run`, `AppSpec<State>`, `.scene(name, fn)`, and the view called once. Flags `--snap`, `--scene`, `--size`, `--scale`, `--tree`, `--list-scenes`. A JSON Schema for the tree dump, generated from `schema/props.json` and checked in. `examples/hello` (static: scenes `off` and `on`). Startup marks for the unexplained 33 ms Mac gap (D-55).
- **Depends on:** the snapshot removal.
- **Failure list first (flag parser, scene table):** unknown flag, missing value, unknown scene, zero or huge size, unwritable output path, `--snap` with no GPU adapter.
- **E2E:**
  - `hello --snap` 10 times per adapter (hardware, WARP, Metal): all 10 files have one SHA-256.
  - `--tree` validates against the schema, and two runs are byte-equal.
  - `--list-scenes` prints `off` and `on`.
  - Each listed failure exits 2 with a one-line message.
  - Every Solid example still equals its C++ twin.
- **Artifact:** `artifacts/e2e/hello/`: PNGs, `tree.json`, hash list.

### M2. Paint primitives

- **Builds:** the single instance format, borders, per-corner radii, linear gradients, shadows, opacity. New props in `schema/props.json` and matching builder methods. The D-54 `FrameBinding` follow-up and the D-54 `CopySrc` measurement.
- **Failure list first (instance packing, shaders):** struct and WGSL layout disagree, border wider than half the box, radius larger than half the side, zero-size box, gradient with equal stops, shadow blur of 0, opacity out of range, premultiplied against straight alpha mix-up at the sRGB-encoded blend (D-31).
- **E2E:**
  - A new `examples/paint-lab` with one scene per primitive and one combined scene. Goldens at 1x and 2x.
  - Pixel probes at known points (border color at the edge, fill at the center, shadow falloff monotonic outward).
  - The WASM render target equals native exactly in Helium for the paint-lab scenes (run on the developer machine, D-52).
  - stress-daw `work` within 10% of D-50 on both OSes. Mac footprint still passes `bun run bench:mem-limit`.
- **Artifact:** `artifacts/e2e/paint-lab/` with a contact sheet.

### M3. Clips and transforms

- **Builds:** `clip` with rounded corners, the transform props chosen in Q4, clip-aware subtree bounds, and a tree-only hit-test function (no events yet).
- **Failure list first (clip stack, bounds, hit-test):** nested clips that do not intersect, clip on a translated parent, child translated into view by a live slot under a clip, clip change not clearing cached bounds, text ink outside its box under a clip, hit on a clipped-away part, hit on a node with zero size, point exactly on an edge, stale id.
- **E2E:**
  - paint-lab clip and transform scenes with goldens and probes.
  - A `--hit x,y` debug flag prints the node key. A table of points and expected keys runs per scene.
  - The stress-daw subtree-culling E2E still passes, with the same visited-node counts.
- **Artifact:** goldens plus `hits.json`.

### M4. State, events and scripted input

- **Builds:** `Cx<State>`, `on_press`, the reconciler, the handler table, event records, the virtual clock, `--script`, `--trace`, `--at`. Windowed pointer press on Win32 and Cocoa if Q3 says so.
- **Failure list first (reconciler):** duplicate keys under one parent, a key that changes element type, reorder with and without keys, a child moved to another parent, text content change, prop removed (must `UNSET`), handler called after its node was destroyed, state changed inside `view`, a handler that changes state twice (one rebuild), id slots exhausted, a refused batch leaving the runtime's `El` tree ahead of the engine tree.
- **Failure list first (script runner):** malformed JSON, unknown step, unknown key, tap on a node that is culled or clipped away, `wait` that never goes idle, assert on a missing prop.
- **E2E:**
  - `hello --script tap.json`: the label reads "Lights on", the switch fill changes, the knob's x moves 16 points (read from two tree dumps, like Rune's own hello test).
  - The trace shows the tap produced only prop and text ops: no CREATE and no DESTROY.
  - The tree after the tap equals `--scene on`, ids included.
  - One case per listed failure.
  - The same script gives the same tree dump on Windows and the Mac (P7).
- **Artifact:** `artifacts/e2e/hello-script/`: `run.jsonl`, PNGs and trees before and after.

### M5. Performance, damage, sanitizers, report

- **Builds:** a `--bench` path in `scx::run` that writes `perf.json`. A 5,000-node static scene. Damage tracking as Q2 decides. The sanitizer job as Q6 decides. Cross-machine goldens as Q5 decides. Removal of `hello-window` and `hello-tree` (P8). `plans/phase-1-report.md`.
- **E2E:**
  - 5,000 nodes: p95 under 2 ms on both machines, 2,000 frames after 300 warm-up.
  - Goldens pass on Windows hardware, WARP, Mac Metal and the hosted Mac runner.
  - The sanitizer run of the C++ E2E set is clean.
  - An idle window still presents nothing (D-40).
- **Artifact:** the report with every exit criterion, its number and its source.

## 4. Carried risks

**In Phase 1:**

| Risk | Where | Why now |
| --- | --- | --- |
| Event buffer never verified | M4 | The scripted tap needs it. |
| D-54 `FrameBinding` type | M2 | `draw_run` is rewritten there. Doing it later means touching it twice. |
| D-54 `CopySrc` only when capturing | M2 | Headless capture is the main Phase 1 path. One measurement. |
| Unmarked 33 ms on the Mac (D-55) | M1 | Marks added in `scx::run` cover every app. Marks only, see Q7. |
| 1 s Mac acquire stall | M5 | No work. The bench runs report `acquireAll` if it returns. |
| Mac stall test never recorded | M5 | One run of an existing test. Phase 4 needs the baseline. |
| Plan wording (D3D12, `scx-layout`) | M5 | Text only. |

**Waiting:**

| Risk | Until | Why |
| --- | --- | --- |
| Thin Mac startup margin (about 5 ms, less the snapshot's 1 to 2.5 ms) | Q7 | Phase 1 has no startup criterion and `hello` has no V8. The time is in Cocoa window creation and loading before `main`. |
| CPU-drawn first frame (D-41) | After Phase 1 | A CPU rasterizer must match every primitive, and Phase 1 changes the primitive set. Paint already outputs a backend-neutral `Scene`, so the option stays open. |
| Watchdog and the V8 fatal exit 133 | Phase 2 | They are JS runtime work, and Phase 2 hardens the bridge. Phase 1 runs no new JS. |
| D-54: is the 72 MB a one-time pool | Unscheduled | Nothing depends on it. |
| Browsers other than Helium, WebGL2 fallback | Phase 2 | The WASM exit criteria live there. Phase 1 only keeps Helium parity. |
| Intel iGPU, D3D12 default per adapter | When hardware exists | No machine to test on. Q5's tolerance is what protects goldens there. |
| PresentMon writes no CSV | Next bench work | Phase 1 timing comes from `perf.json`. |
| Text cache budget (8 MiB) | Phase 3 | Wrap width joins the key then. |
| Mac first launch (about 500 ms) | Phase 6 | It concerns installed binaries. |
| V8 sandbox, private JSC API, `babel-preset-solid` rc | Phase 2 | No Phase 1 code touches them. |

## 5. Open questions

**Q1. Does the knob animate in Phase 1?** Rune's hello springs the knob across. Our plan puts motion in Phase 4.
- A. The knob jumps. `.motion()` is accepted and stored, `ANIMATE` stays ignored. `--at` moves the virtual clock, which only timers observe. **Recommended.** Criterion 3 holds as written.
- B. Pull a minimal spring for paint props into Phase 1. This adds about a milestone and starts `scx-motion` early.
- C. Jump, and leave `--at` out until Phase 4.

**Q2. What does "damage tracking" mean in Phase 1?**
- A. The engine computes a damage rect per frame from changed bounds, reports it in the trace and `perf.json`, and draws no frame when it is empty. Frames are still drawn whole. **Recommended.** Full-frame `work` is already about 0.5 ms on the stress scene.
- B. Scissored partial redraw over a retained last-frame texture. It costs a second full-size texture, which matters on the Mac (D-53).
- C. Move damage tracking to Phase 4 with the render thread.

**Q3. Do real windows get pointer input in Phase 1?**
- A. Yes, press and release only, on Win32 and Cocoa, feeding the same input records as scripts. **Recommended.** It exercises the platform interface on both OSes (D-04) and makes the windowed hello work.
- B. No. Windows stay display-only until Phase 4.

**Q4. Which transforms?**
- A. Translate and scale. Clips stay axis-aligned and culling stays cheap. Rotation waits for a need. **Recommended.**
- B. Full 2D affine with rotation and an origin. Clips, bounds and hit-testing all get harder.

**Q5. How are cross-machine pixels checked?**
- A. One golden set in the repository (`tests/e2e/golden`), with the P1 tolerance. Same-machine runs must still be byte-identical. **Recommended.**
- B. One golden set per OS and adapter, exact match. More files, and every driver update breaks them.
- C. No stored goldens. CI uploads each machine's PNGs and a last job compares them with each other.

**Q6. What does the sanitizer criterion cover?**
- A. Mac: ASan, UBSan and a leak check on the C++-only executables in CI. Windows: MSVC ASan on the same set, no leak check. JS executables are left out. **Recommended.** Unverified: whether LeakSanitizer works on arm64 macOS with our LLVM. If not, M5 uses `leaks --atExit`.
- B. Mac only.
- C. Everything, including V8 executables. This needs instrumented V8 and Dawn builds.

**Q7. The thin Mac startup margin.**
- A. Add marks in M1, measure, and report. Fix in Phase 1 only what turns out to be our own code. **Recommended.**
- B. Cut Cocoa window creation and startup order now. D-55 rejected this once.
- C. Change the limit.

**Q8. Opacity.**
- A. A node's opacity multiplies into its descendants. Overlapping children show through each other. No extra texture. **Recommended for Phase 1.**
- B. Isolated groups drawn to a layer and composited. Correct for overlap, but it needs offscreen passes that Phase 4 overlays will design anyway.

## 6. Rework needed first

1. **Example scaffolding.** Each example has its own options parser, app class and `main`. M1 replaces them with `scx::run`.
2. **The builder is write-once.** `Element::emit` and `build()` create a fresh tree and commit. There is no state, no handler, no diff. M4 adds the reconciler. Settle the `Element` data shape in M1 so M2 and M3 only add methods.
3. **`Scene` and its instances.** `RectInstance` holds rect, radius and color, and paint clips nothing. M2 replaces the instance and the shaders.
4. **Subtree bounds assume translate only.** M3 extends D-50's cached bounds for clips and scale, keeping the stress-daw visit counts.
5. **`FrameRenderer` lives in `scx-headless` but drives windowed frames too.** Move the frame pipeline into `engine/scx` in M1.
6. **Platform events.** `EventKind` has close, resize and expose only. Pointer events are added in M4 if Q3 is A.
7. **`scx-core`.** It has color, geometry, `nth`, version and the startup trace. It needs the clock, and the tokens `hello` uses (`tok::theme`, `tok::accent`, `type::title`).
8. **Sanitizer build.** `mac-asan` exists and CI never runs it. There is no Windows ASan preset.
9. **Snapshot removal in flight.** M1 starts from the commit that lands it.

Not verified by this design: the tree dump's exact fields (M1 checks them before writing the schema), and the LeakSanitizer point in Q6.
