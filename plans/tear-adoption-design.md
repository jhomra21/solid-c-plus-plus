# tear adoption design: generated apps and rules for every app (D-62)

Status: proposal for the owner, 2026-12-20. Nothing here is decided beyond D-62. Written against master after Phase 2 M6 (D-61).
Sources: `docs/decisions.md` (D-01 to D-62), `plans/phase-2-design.md`, `plans/handoff.md`, the header of every `tools/e2e/*.test.ts`, the harness files in `tools/e2e` and `tools/web`, `schema/*.json`, the READMEs under `engine/` and `packages/`, `.github/workflows/ci.yml`, and tear at branch `dev` (README, PRINCIPLES, DETERMINISM, AGENTS, the skill, the book pages on layers, hosts, systems, browser, concurrency, host protocol, CLI and TypeScript property tests, `tear_pbt.h`, `hosts/swift`, `hosts/browser/src/chromium.ts`, its CI workflow).

The inventory in section 7 is from the test files' headers (their failure lists), not from reading every test body.

## 1. The principle

The owner's requirement: "Since what we're building is building blocks essentially for others to build apps, we can't possibly test all edge cases."

scx is a framework. Its input is other people's apps. Today's tests run a handful of apps we wrote (`hello`, `cards`, `stress-daw`, the labs, and one fixture per failure-list row). Each proves one case we thought of. An app author will combine primitives, styles, edits, input and reloads in ways no fixture has.

So this design does not port fixtures to tear one by one. It has three parts:

1. **Generators** make whole apps and their usage, from the schema tables, so a new prop, shorthand, token or primitive is tested without anyone writing a test.
2. **Rules** state what must hold for every app. No rule compares the engine with a second implementation of it. The oracle is always the real code in another state: a fresh process, another backend, a full repaint, or the engine's own checking mode.
3. **Reach**: tear runs the generated apps on the real binaries and the real WASM build, shrinks a failure to a small app, and prints it as source a person can read.

The hand-written examples stay, in a smaller role: they anchor what generation cannot prove (section 9).

## 2. What was checked

**Run on this Windows PC (tear 0.4.0, Bun 1.4.4), in a scratch folder outside the repo:**

| Check | Result |
| --- | --- |
| `npm view @anomaly/tear dist-tags` | `latest` 0.4.0, with prebuilt CLI binaries for win32, darwin and linux (x64 and arm64). |
| `bunx --bun tear doctor` | `PASS` on `windows/x86_64`; TypeScript model and property layers ready. |
| `tear init`, `--plant-bug`, `--replay <token> --twice`, `--fixed --runs 200` | Bug found with a token, token reproduced it, fixed variant passed 200 of 200. |
| A spike model whose host starts the real `scx-hello.exe --script … --tree …` per action | 20 trials, 160 steps, about 9.6 s. A planted bug was found, shrunk from 6 steps to 3, and replayed. |
| A property test with `@anomaly/tear/pbt/bun` under `bun test` | A planted false rule failed with a minimal input; `.tear-failures/` was written. |
| Cost of one headless `scx-hello` process, median of 10 (320x200) | `--tree` (no GPU): 11 ms release, 23 ms debug. `--snap`: about 250 ms on the hardware adapter, about 140 ms on WARP. GPU startup is nearly all of the snap cost. |

**Read, not run:**

- **tear's CI** exists but is narrow: two Ubuntu jobs. Nothing upstream runs on Windows or macOS. Its docs list `tear test` and Rings 0 to 3 on Windows; a local-host test uses Ring 2 only unless `TEAR_DET=1`, so processes our hosts start are not hooked.
- **tear's browser host** launches Playwright's `chrome-headless-shell` with SwiftShader, takes no executable path, and its docs say "Real GPU execution is not available under `browser()`". It conflicts with D-49 and cannot draw our canvas (Q1).
- **`tear_pbt.h`** (ABI 2) is a driven core: a C++ binding would supply its own generators, run driver and failure files. Prebuilt libraries exist for Linux, macOS arm64 and iOS; none for Windows.
- **`tear export`** compiles a model token (`tpbt1_`) into a Vitest, Jest or Bun test. A property failure is pinned with `.example(value)` instead.

**Not verified:** tear on the Mac and on GitHub runners; `--schedule`; whether exported tests pass our Oxlint rules; whether tear's model-side generator descriptions (`g.*`) can express a recursive tree (the design avoids needing it, section 3); the cost of a snapshot inside a process that keeps its GPU device (measured in T1).

## 3. Generators

**One description, the app spec.** A generated app is plain JSON, not source:

- `nodes`: a flat list. Each node has a `parent` (an index into the nodes before it), a primitive (`View`, `Text`, `Pressable`), an optional `key`, a `style` (a list of entries), and for `Text` its content.
- `usage`: a list of steps (edits, input, waits, reloads), section 3.2.

A flat list is valid by construction and shrinks well: dropping a node re-parents its children to an earlier node, and dropping a style entry leaves a valid style. It also needs no recursive generator.

**Three ways to run a spec, all real code:**

| Runner | What it exercises |
| --- | --- |
| `gen-app` bundle: one Solid app that reads the spec from `scxLaunch` and builds it from `@scx/primitives`, with a store that the edit steps change | `@scx/solid`, shorthand expansion, `props.ts`, the op writer, events, timers; on V8, JavaScriptCore and WASM. No bundling per case. |
| `scx-gen` executable: reads the same spec and builds it with the C++ builder, `Cx<State>` and the `Reconciler` | The C++ API (D-08), and the sanitizer job, which cannot run the JS executables (D-57). |
| Printed TSX: the spec written out as a normal `app.tsx` and bundled | Solid's compiled templates, which the interpreter does not use. Nightly only, because it bundles per case. It also checks the printer. |

### 3.1 What is generated, and from which table

| Generator | Source | Contents |
| --- | --- | --- |
| Values | `schema/props.json` (63 props; kinds `f32`, `enum`, `color`, `u32`, `str`, with `min`, `max`, `group`, `layout`) | Per kind: defaults, bounds, just inside and just outside each bound, 0, fractions, very large; for the invalid class also the wrong kind, `NaN`, infinities, `null`, unknown enum names. |
| Styles | `props.json`, `schema/shorthands.json` (18 shorthands with typed params), `schema/tokens.json` | Lists of prop, shorthand and token-fragment entries, including two entries of one group, a shorthand with a prop it expands to, and flags set to `false`. |
| Text | none (a fixed alphabet list in the generator) | Empty, one character, long (past the window), spaces only, non-Latin scripts, combining marks, emoji and emoji sequences, lone surrogates, an embedded NUL. Inter has no glyphs for most of these, so the missing-glyph path is exercised on purpose. |
| Trees | `elementTypes` in `props.json`, the exports of `@scx/primitives` | 1 to about 30 nodes, depth to about 6, keys from a set of about 6 names so collisions and moves happen, `Text` only with text children. |
| Edits | the spec itself | Insert, remove, move, reorder keyed children, set and unset a style entry, set text, swap a primitive under one key, toggle `onPress` and `disabled`. |
| Input | the laid-out tree | Tap a key; pointer down and up at node centres, edges and off-node points; a press that ends on another node; a node removed between down and up; bursts. Pointer move is added when the engine has it (today the input records are press and release, D-57). |
| Handlers | a closed set | A handler is one of: change own style, change text, remove self, remove a sibling, add a child, set a timer, throw. Apps are not arbitrary programs; see section 9. |
| Timers | a small set of delays (0, 1, 4, 16, 50, 100, 400 ms) | `setTimeout`, `setInterval`, clear a live or unknown id, timers set or cleared inside callbacks, waits. |
| Reloads | other generated specs | A good bundle (another spec), one that throws at load, one that loops (short watchdog), one cut off mid-file (written without the CLI's temp file and rename), the same bytes again. |
| Op streams | `schema/ops.json` (opcodes, argument types, limits) | Raw batches for the decoder: valid ones from the product's own writer, and mutated ones. The C++ fuzzer keeps the million-batch run. |

**New schema entries are covered without a new test.** The generators read `schema/generated/*.ts` when they run. A coverage requirement lists every prop, shorthand, token, opcode and primitive by name, taken from the same tables, and a run fails when one never appeared. So adding a prop to `props.json` either gets it generated or turns the suite red.

**Sizes stay small** (tear's own rule): a few nodes, a handful of keys, short lists, small numbers. Collisions and boundaries are where the bugs are. Large scenes stay with `stress-daw` and the fuzzer.

### 3.2 How a failing app is shown

tear shrinks the spec and the usage list to the smallest one that still fails. The runner then writes two things into `artifacts/tear/failures/<test>-<token6>/`:

- **`app.tsx` and `script.json`**: the shrunk app as ordinary source, and its usage in the existing `--script` format. Anyone can run it with `scx dev` or `scx-app --script`, with no tear involved.
- **`ops.txt` and `ops.bin`** when the failure is below the JS layer: the op list one per line with names from `ops.json`, and the same batch for `scx-ops-replay`.

What the owner reads looks like this (illustrative, not real output):

```tsx
// rule: edits-equal-fresh   seed 7   replay: PBT_REPLAY=tpbt2_… bun test tools/tear/props/edits.prop.test.ts
export default () => (
  <View key="a" style={{ direction: "row", clip: true }}>
    <Text key="b">é</Text>
    <View key="c" style={{ size: [0, 4] }} />
  </View>
);
// usage: move "c" before "b"; set style of "a": { clip: false }
// expected: tree equals a fresh mount of the final app.  observed: "c" has width 4.
```

**Pinning a found failure:**

- A property failure: the shrunk spec goes into `tools/tear/pins/<name>.json` and is added to the property with `.example(...)`; the printed `app.tsx` and `script.json` sit beside it.
- A model failure: `tear pin`, then `tear export --pins --runner bun` (Q5), plus the same printed pair.

The printed pair is the durable form. It still runs if a tear upgrade changes tokens.

## 4. Rules that hold for every app

Each rule is a named assertion (the name is tear's failure identity). "Fresh" always means a new process or a new engine instance given the final state directly.

| Rule | Statement | How it is checked, with no second implementation |
| --- | --- | --- |
| `valid-never-fails` | For any valid app and usage: no crash, no engine refusal, no error report, no hang. | Exit code and liveness; the batch result is always `applied`; `Tree::check_invariants()` passes; `SCX_DAMAGE_CHECK=1` is on; `scx-gen` runs under ASan and UBSan. |
| `invalid-stops-at-call-site` | An invalid value throws where the app set it and never reaches the engine (D-61 Q5). | The write throws; no op was written; the tree hash is unchanged; the next valid write works. An engine refusal is a failure whatever the input. |
| `backends-agree` | V8, JavaScriptCore and WASM give the same tree dump, ids included, for the same app and usage. The C++ runner gives the same tree with ids stripped. | Dumps compared at step boundaries (D-44's promise order difference is inside a step). |
| `edits-equal-fresh` | After any usage, the tree equals a fresh mount of the app's final state (ids stripped). | A second engine is given the final spec. This covers the reconciler, Solid's updates, unset on shorthand change, and group last-write-wins. |
| `retained-equals-full` | Incremental damage, batch reuse and culling draw the same pixels as a full repaint of the same tree (D-59). | In one process: snapshot the retained frame, forget the kept frame (what `--bench-cold` does), snapshot again; the two must be byte-identical. Culling off must give the same bytes. The damage checking mode covers the instance level on every case with no GPU. |
| `layout-sane` | Rects are finite; sizes are not negative; the root is the viewport. | Read from the tree dump. |
| `paint-props-move-nothing` | Changing a prop the schema marks as not `layout` changes no rect. | Edit, then compare rects. The prop list comes from `props.json`. |
| `absolute-is-independent` | Adding, removing or reordering absolutely positioned siblings moves no other node; `--scale` and the op buffer size change no rect. | Edit or rerun, then compare rects. |
| `clip-holds` | Nothing of a child is drawn outside a clipping ancestor, and no hit lands there. | Pixels outside the clip box equal the picture without the child; hit points outside the clip never return the child. |
| `hit-agrees-with-boxes` | A hit is inside the hit node's box and every ancestor clip; the handler that runs is the hit node's. | Hit answer against the dump's window rects. In the flat-colour mode (opaque fills, no text, shadow or opacity) also against pixels: the colour under the point is the hit node's fill. |
| `reload-leaves-nothing` | After a reload into app B, whatever happened in app A: the tree with ids equals a fresh process of B; no timer or event of A reaches B; a failed reload leaves A's tree unchanged. | A fresh process of B; A's timers and handlers write a marker that must never appear after the reload; pending-timer and handler counts equal the fresh process. |
| `nothing-left-behind` | After the app removes everything, the engine is as empty as at the start. | Node, timer and handler-table counts return to their starting values. The memory bound over 50 reloads stays its own test (`dev.test.ts` row 5). |
| `replays-exactly` | The same app, usage and seed give the same tree and the same pixels on one machine. | `--twice` on trees; pixel hashes of two runs equal. Across Windows, the Mac and WASM, the tree hashes of a fixed batch are stored in the repo, as the fuzzer's are; pixels across machines use D-57's tolerance. |

A rule that needs knowledge of what the layout should be (where a flex child lands) is not here on purpose. That would be a second layout engine. Those answers stay with the parity tests against Rune's captures and the hand-computed rects in `cards.test.ts`.

## 5. Pixels in generated tests

**How.** Pixels come from the engine's offscreen render target, read back, never from a window or a canvas (D-52). The drive mode (section 6) gets a `snap` step that returns a SHA-256 of the raw pixels and writes a PNG only on failure.

**Which comparison.**

| Comparison | Bar |
| --- | --- |
| Same process, same tree (`retained-equals-full`, culling on and off) | Byte-identical. |
| Two runs on one machine (`replays-exactly`) | Byte-identical (D-57). |
| Across machines or adapters | D-57: a pixel differs when a channel is off by more than 2 levels; at most 0.5% may differ. Nightly only. |
| WASM against native | Local machines only (Helium needs a hardware adapter); the existing `wasm.test.ts` criterion stays the gate. |

**Cost.** Measured: a process that only lays out costs 11 to 23 ms; one that also starts a GPU costs 140 ms (WARP) to 250 ms (hardware). So pixel cases must share one process that keeps its device. The cost of a snapshot in such a process is not measured yet; T1 measures it before any budget is fixed.

**Budget (proposal, Q8).**

| | Every commit | Nightly |
| --- | --- | --- |
| Tree rules | 100 cases per property (tear's default), every backend | 1,000 cases (`PBT_PROFILE=nightly`) |
| Pixel rules | 20 cases per property, viewport at most 320x200, one process | every case |
| Models (input, timers, reload) | 50 runs each, seed 1 | 2,000 runs, a dated seed printed in the log |
| Printed-TSX runner | not run | 50 apps |
| Target time | 4 minutes per OS for all tear steps | 30 minutes |

On CI the Windows runner has no GPU, so pixel rules run on WARP there; the hardware adapter is covered on the developer machines.

## 6. How tear reaches our code

| Option | Cost | Determinism | Windows and Mac |
| --- | --- | --- | --- |
| **A. TypeScript local hosts and properties in Bun** that start the real binaries, load the WASM module in-process (as `tools/web/node-run.ts` does), and drive Helium through `tools/web/browser.ts` | Low. Two small C++ additions (below). | Headless runs read no wall clock; every choice is recorded input. Measured with `--twice`. | Run on Windows here. Mac unverified. |
| **B. A C++ host library speaking host protocol v4** | High: strict JSON-lines codec, chunking, two channel kinds, its own failure list, and a protocol that has changed version three times. | Best on paper: tear's `nowNs` would set `scx::VirtualClock`. | Unverified. |
| **C. C++ property tests over `tear_pbt.h`** | High: generators, run driver and failure files in C++, and a Rust build for MSVC. Generators would exist twice. | Same engine. | No Windows library published. |

**Recommendation: A.** One set of generators in TypeScript drives every backend, including the C++ API through `scx-gen`. Reopen B if a model needs tear to order messages between two of our processes, and C if a C++-only rule is too slow through a process (Q3).

**C++ additions:**

- **`--drive` on `scx::run`.** Reads one script step per line on stdin and prints one JSON line per step, feeding the existing `ScriptMachine` (D-61 M5). New steps: `call` (an app function), `reload-check` (what the `--dev` deadline runs, now), `snap` (hash, optional full repaint), `state` (tree hash, counts, clock, next timer, error reports, `check_invariants` in debug builds). Unverified: whether `--dev` reloads in a headless run today.
- **`scx-gen`.** The spec runner for the C++ API.

**Quiet.** The headless runner is one thread and synchronous: when a step's reply line is written, the frame order has finished. For WASM in Bun, the call returned. For Helium, the step resumed and one animation frame passed. A timer due later does not make the app busy.

**Clocks.** One clock per trial, the engine's (`scx::VirtualClock`, or the TypeScript `VirtualClock` on the web). tear's own virtual clock stays off: it patches timers in the test's Bun process, where our app does not run. Time is a recorded `wait` step.

**Outside tear:** the windowed loop on the real clock, vsync, the watchdog thread, the CLI's file polling, Helium's scheduling. Tests either avoid them or assert only the outcome.

## 7. Inventory of the existing tests

Classes: **Rule** (replaced by a generated test; the rule is named), **Keep**, **Later**. A row is deleted only under the deletion rule (Q4): the commit shows, in `artifacts/tear/replaced.md`, the generated test failing on a planted bug of that row's kind.

| File | Rows | Class | Why |
| --- | --- | --- | --- |
| `reconcile.test.ts` | 1 to 12, 13, ticker | Rule: `edits-equal-fresh`, `valid-never-fails` | Twelve fixed before-and-after scenes are one rule over generated edits. |
| `solid-writer.test.ts` | word-count, float-bits, utf8-strings, chunk-flush, id-reuse, frame-seq, overflow, prop kinds, cycle, anchor, dead-node, virtual-marker | Rule: `backends-agree`, `edits-equal-fresh`, buffer size in `absolute-is-independent` | Writer and shadow tree against the real decoder, for any app. |
| `shorthands.test.ts` | 3, 4, 5, 6, 7, 8 | Rule: `edits-equal-fresh`, `invalid-stops-at-call-site` | Last write wins, unset on change, flags, wrong arguments. |
| `events.test.ts` | 1, 2, 3, 6, 7, 10, 12, 13 | Rule: `hit-agrees-with-boxes`, `valid-never-fails`, `invalid-stops-at-call-site` | Stale nodes, handlers that destroy, full buffer, throwing handlers, `LISTEN` drift, reads, refusals. |
| `timers.test.ts` | 2, 3, 6, 7, 9, 10 | Rule: timer rules in T3 | Order, starvation, throwing, bad arguments, the clock. |
| `dev.test.ts` | 1, 4, 6, 12, 13, 16, 17 | Rule: `reload-leaves-nothing` | Each is one hand-picked order of saves; this area had a crash one run in four. |
| `text-cache.test.ts` | 1, 2, 3, 6 | Rule: `retained-equals-full`, `edits-equal-fresh` | "Equals a fresh process" and "culling on equals off" are already universal rules run on five fixtures. |
| `clip-transform.test.ts` | `[live-clip]`, `[clip-change]`, `[stale-id]`, `[bad-point]` | Rule: `retained-equals-full`, `clip-holds`, `hit-agrees-with-boxes` | Same shape as above. |
| `damage.test.ts` | 17 to 25 (missed marks) | Rule: `retained-equals-full` | The checking mode is the oracle; generated edits replace hand-picked ones. |
| `cards.test.ts` row 9, `cards-solid.test.ts` row 7 | | Rule: buffer size | A small op buffer gives the same tree, for any app. |
| `hello-script.test.ts` row 6 | | Rule: `replays-exactly` | |
| `damage.test.ts` 1 to 16; `clip-transform.test.ts` hit and probe tables; `text-cache.test.ts` 4, 5 | | Keep | Exact rectangles, exact pixels and counts are answers a rule cannot derive. |
| `dev.test.ts` 2, 3, 5, 7 to 11, 14, 15, 18 to 22 | | Keep | CLI examples, memory series, reload time, idle CPU, Helium, process death, watchdog. |
| `events.test.ts` 4, 5, 8, 9, 11; `timers.test.ts` 1, 4, 5, 8, 11, 12, 13 | | Keep | Corrupt cursors (fuzzed), WASM memory growth, the hit table, real clicks, the window loop, the pinned JavaScriptCore difference. |
| `hello`, `hello-solid`, `cards`, `cards-solid`, `paint-lab`, `goldens`, `tokens`, `schema`, `primitives`, `stress-daw`, `wasm`, `hello-script` 1 to 5 and 7 | rest | Keep | Parity with Rune and between twins, goldens, generators, type checks, GPU, payload (D-62). |
| `bench.test.ts`, `startup.test.ts`, `pointer-window.test.ts` | all | Keep | Performance, startup, a real window. |
| `ops-replay.test.ts`, `fuzz.test.ts` | all | Keep | One example per decoder reason, and the C++ fuzzer at a rate TypeScript cannot match. |
| `js-bridge.test.ts` | all | Later | One example per runtime fault; a lifecycle model is a later pass. |
| `failure-list.test.ts` | all | Keep, extended | It must accept a row that names a rule. |
| `tools/build`, `tools/lint` tests | all | Keep | Tooling. |

Deleted as redundant: none. Nothing is redundant until the generated test has been seen to catch what the row catches.

## 8. Milestones

Each milestone is one worker, linted, verified on Windows and the Mac, and committed before the next. All come before Phase 2 M7 (D-62). Sizes are working days for one worker with review, an estimate; the total is about 19 to 22 days, up from the first draft because the generators are the main work.

Order: the generator comes first because every rule needs it. Reload is the riskiest area but needs generated apps to reload into, so it is T4; its pass 1 is small.

Checks for every milestone: the checks in AGENTS.md, plus `bun run test:tear`, `bun run test:tear:plant` and `bun run test:props`. New TypeScript follows D-24 with no suppression; new C++ follows D-25 and gets its failure list in its README first. Artifacts go to `artifacts/tear/<milestone>/`: each run's JSON report, each planted-bug failure with its token and printed app, and the `--twice` result.

Every rule ships with a planted bug it is seen to catch (Q2), and each pass is small first: few generators, one rule, then one addition at a time.

### T0. Install, wiring, the first rule (2 days)

First rule: `invalid-stops-at-call-site` over generated values for every prop and shorthand, in-process on the WASM module. It needs only the value generator.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | tear works here and not on the Mac or a runner. | The same test passes, fails on its plant and replays on Windows, the Mac, `windows-latest` and `ubuntu-latest`. A platform where it does not is reported, not skipped. |
| 2 | The `tear` launcher needs Node. | Every script calls `bunx --bun tear`. |
| 3 | A tear release changes tokens or the API. | `@anomaly/tear` pinned exactly at 0.4.0; an upgrade is its own commit that reruns every plant and pin. |
| 4 | Our Oxlint rules do not fit tear's API shape. | The first test passes `bun run lint` with no suppression and no cast; otherwise stop and ask (D-24). |
| 5 | A test passes because it checks nothing. | `test:tear:plant` runs every test with its bug planted and requires a failure with the expected rule name. A test with no plant fails the script. |
| 6 | The value generator is written by hand and misses a prop. | It is built from `schema/generated`; the coverage requirement names every prop and shorthand; a case adds a prop to a copy of the schema and sees it generated. |
| 7 | tear exits 2 (nothing ran) or 3 and CI reads a pass. | `tools/tear/run.ts` fails on every exit code but 0. |
| 8 | Failure files are committed, or lost on CI. | `.tear-failures/` in `.gitignore`; CI uploads it and `artifacts/tear` on failure. |

**Builds:** `@anomaly/tear` as an exact devDependency; `tools/tear/` (`gen/`, `hosts/`, `props/`, `models/`, `pins/`, `run.ts`, `README.md`); scripts `test:tear`, `test:tear:plant`, `test:props`, `test:tear:nightly`; `tools/tear` in `tsconfig.json`; the three scripts in the `check` job on both OSes and the WASM-only ones in the `wasm` job; the tear skill copied from `node_modules/@anomaly/tear/skills/tear/SKILL.md` (never through `npx skills`).

**Exit:** rows 1 to 8 pass; the time of the tear steps is reported.

### T1. The app generator, the printer, mount rules (4 to 5 days)

Rules: `valid-never-fails`, `layout-sane`, `backends-agree` (V8, WASM in Bun, JavaScriptCore on the Mac), `replays-exactly` for trees.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | Generated apps are mostly trivial (one node, default styles). | Coverage requirements: depth of 3 or more, a clip, a transform, an absolute node, each text class, each primitive, in a stated share of cases. |
| 2 | The generator makes invalid apps, so `valid-never-fails` fails for the wrong reason. | Valid apps are built from valid values only; a failure whose printed app does not type-check is a generator bug and fails a separate check. |
| 3 | A failing app does not shrink to something readable. | For each planted bug the shrunk app must have at most 5 nodes; the printed `app.tsx` is the artifact. |
| 4 | The printer writes source that is not the app that failed. | The printed app is bundled and run; its tree must equal the interpreter's (the nightly printed-TSX runner, and always on a failure). |
| 5 | The interpreter app has the bug, not the engine. | `gen-app` is small and typed; planted bugs live in engine and package code only; the C++ runner and the printed-TSX runner build the same spec by two other paths. |
| 6 | The drive mode is a second interpreter that drifts from `--script`. | It feeds the same `ScriptMachine`; `tap.json` line by line gives the trace and tree of `--script tap.json`. |
| 7 | A reply line is written before the frame work finished. | The `state` step reports no pending batch and no due timer after every step. |
| 8 | A failed case leaves `scx-app` running. | Hosts end their child on close; the runner ends strays, as `dev-harness.ts` does. |
| 9 | Both backends share a bug and agree. | `valid-never-fails` and `layout-sane` check each side alone. |
| 10 | Cross-OS tree hashes differ for a real reason (float order, D-58). | The stored-hash check is reported per app; a difference is a finding to investigate, not a tolerance to widen. |

**Builds:** `tools/tear/gen/` (values, styles, text, trees), `print-app.ts`, the `gen-app` bundle, `--drive` with `state` and `call`, `hosts/native.ts`, `hosts/wasm.ts`, `props/mount.prop.test.ts`, `tools/tear/fixtures/tree-hashes.json`.

**Exit:** the four rules pass on every backend, each catches its plant, each plant shrinks to a printed app of at most 5 nodes.

### T2. Edits, pixels, hits (4 to 5 days)

Rules: `edits-equal-fresh`, `retained-equals-full`, `paint-props-move-nothing`, `absolute-is-independent`, `clip-holds`, `hit-agrees-with-boxes`, `nothing-left-behind`; `backends-agree` for the C++ runner.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | Pixel cases start a GPU each and take minutes. | One process per property keeps its device; the cost per snapshot is measured first and the per-commit count set from it (section 5). |
| 2 | The "full repaint" snapshot reuses the kept frame after all. | The `snap` step's reply says which path ran (`whole` damage, batch rebuilt), as `perf.json` does. |
| 3 | The flat-colour hit check passes because every node has one colour. | The mode assigns each node a distinct opaque fill; a case with two equal fills is discarded. |
| 4 | Edits never make a keyed move, a slot reuse or a reparent. | Coverage requirements for each. |
| 5 | The "fresh" engine shares state with the one under test. | A new engine instance or process per comparison. |
| 6 | `scx-gen` and `gen-app` read the spec differently. | Both are generated from one spec schema; `backends-agree` with ids stripped is the check. |
| 7 | A pixel difference is driver noise, not a bug. | Same-process comparisons are exact by construction; cross-machine ones use D-57's tolerance and run nightly only. |

**Builds:** the edit generator, `scx-gen`, the `snap` step, `props/edits.prop.test.ts`, `props/pixels.prop.test.ts`, `props/hits.prop.test.ts`; `scx-gen` cases added to `tools/build/asan.ts`.

**Exit:** all rules pass and catch their plants on both OSes; pixel cost per case is recorded.

### T3. Input and timers on generated apps (3 to 4 days)

Model tests, because what can be tapped or cleared depends on the app's current state. Timer rules: calls happen in due order then creation order (read from the app's own log, not from a second queue); never early; a cleared timer never fires; nothing is overdue after a wait; `performance.now` is the driven clock; an idle step enters JS zero times.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | The order check rebuilds the timer queue in the test. | It only sorts the app's own log. A review item. |
| 2 | Two timers never collide; taps never hit a node that was just removed. | Coverage requirements: a tie, a zero delay, `tap-on-removed`, `press-ends-elsewhere`, an overlap. |
| 3 | JavaScriptCore fails for the known promise-order reason. | Checks at step boundaries only; the pinned case stays. |
| 4 | The WASM `VirtualClock` and `timers.cc` disagree and the model blames the app. | `backends-agree` runs in the same model, so the report names the backends that differ. |

**Builds:** the input, handler and timer generators; `models/input.tear.ts`, `models/timers.tear.ts`.

**Exit:** both pass on every backend, catch their plants and replay.

### T4. Reloads (3 days)

Rule: `reload-leaves-nothing`, on `scx-app --dev --drive`, reloading between generated apps.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | `reload-check` takes another path than the window's deadline. | Both call one function; the windowed `dev.test.ts` rows that stay still pass. |
| 2 | The model never makes a failed reload, or a reload after input. | Coverage requirements for `reload-ok`, `reload-failed`, `input-then-reload`, `timer-live-at-reload`. |
| 3 | The planted bug (the real M6 one: `RetainedPaint` not detached) crashes only sometimes. | It must be found in the per-commit run count, 20 times in a row on both OSes. If not, the `state` step's checks are strengthened, not only the run count. |
| 4 | A half-written bundle is never really half-written. | The reload generator writes it directly, without `BundleSink`; a case confirms the host saw a partial file. |
| 5 | JavaScriptCore has no watchdog. | The looping bundle is skipped there, with the reason, as `dev.test.ts` row 22 does. |

**Builds:** the reload generator, the `reload-check` step, `models/reload.tear.ts`.

**Exit:** passes on V8 on both OSes and JavaScriptCore on the Mac; catches the plant; replays.

### T5. Deletions, pins, nightly (2 days)

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | A row is deleted and nothing covers it. | `failure-list.test.ts` accepts `rule:<name>` for a row and fails when no test has that assertion name; `artifacts/tear/replaced.md` has a line per deleted row. |
| 2 | A found failure is fixed and never pinned. | The fixing commit adds the pin (section 3.2); CI runs `tools/tear/pins`. |
| 3 | The nightly run fails unseen. | A scheduled workflow on `windows-latest` and `ubuntu-latest` that fails and uploads tokens and printed apps. The Mac nightly is a local run, because hosted macOS runners were unavailable more than once in Phase 2 (D-61 M3, M4). |
| 4 | A red commit is luck, not the diff. | Fixed seed per commit, dated seed nightly (Q8). |

**Builds:** the deletions, the extended `failure-list.test.ts`, `.github/workflows/tear-nightly.yml`, `tools/tear/README.md`, the wording of section 10.

**Exit:** all checks green on both OSes; the owner accepts the deleted rows. Then Phase 2 M7 starts and its report cites the rules.

## 9. What generated testing cannot prove

Stated plainly, with what covers each instead:

| Not proven by generation | Covered by |
| --- | --- |
| **That a picture is right.** The rules prove consistency (two paths agree), not that a radius or a gradient looks as it should. | Rune parity (`hello.test.ts`), the hand-computed rects and probes (`cards`, `paint-lab`, `clip-transform`), the goldens. |
| **GPU and driver differences.** Hardware D3D11, WARP, Metal and Chromium's D3D12 are each a different renderer; CI has no hardware GPU on Windows. | Goldens on the hardware adapter and WARP with D-57's tolerance; the Mac runs; `wasm.test.ts` in Helium. |
| **Real input and its timing.** OS messages, DPI conversion, capture, real pointer timing, the window loop on the real clock, vsync. | `pointer-window.test.ts`, the real-click cases, CGEvent runs by hand on the Mac, the windowed timer cases. |
| **Performance, startup and memory.** A rule cannot say "fast enough". | `bench.test.ts`, `startup.test.ts`, the stress scene, `bench:mem-limit`, the 50-reload memory row. |
| **Arbitrary app code.** Handlers come from a closed set; apps that use live slots, `measure` in their own logic, or large trees are not generated yet. | `stress-daw`; later generator passes add each as its own step. |
| **Thread races** (the GPU startup worker, the watchdog). tear cannot schedule C++ threads. | `startup.test.ts` row 6; the sanitizer job. |
| **Correct shaping of scripts Inter lacks.** Only "no crash, same on every backend, same on replay". | Nothing yet; it arrives with font fallback. |
| **Absence of bugs.** Generation samples. A rule that passes 1,000 cases has not seen the 1,001st. | Nightly runs with new seeds, and pins for everything found. |

## 10. Proposed wording

For the owner to accept or change. Nothing below is applied.

**`AGENTS.md`, section "Checks", one new paragraph:**

> scx is a framework, so its tests generate the apps (D-62, D-63, `tools/tear/README.md`). A new prop, shorthand, token, primitive, op or runtime feature is covered by adding it to the schema tables or to a generator in `tools/tear/gen`, and, when it brings a new guarantee, by a named rule that holds for every app, with a planted bug the rule is seen to catch. Do not add a hand-written fixture for a case a generator can produce. Do not compare the engine with a second implementation of it. Run `bun run test:tear`, `bun run test:tear:plant` and `bun run test:props`; all must pass before you commit. Parity, golden, performance and startup tests stay in `tools/e2e`. A failure a generated test finds is fixed together with its pin and its printed app.

**`docs/decisions.md`, a new entry:**

> **D-63. Tests generate apps and check rules that hold for every app.** (date)
> - **Why:** scx is building blocks for other people's apps; hand-picked fixtures cannot cover what apps will do (the owner's requirement).
> - **Design:** `plans/tear-adoption-design.md`, milestones T0 to T5, before Phase 2 M7.
> - **Generators** are built from `schema/*.json`; a schema entry that is never generated fails the suite.
> - **Rules** use the real code as the oracle (a fresh process, another backend, a full repaint, the checking mode), never a second implementation.
> - **Reach:** TypeScript hosts and properties in Bun drive the real binaries (`--drive`, `scx-gen`), the WASM module and Helium. No C++ host library and no C++ binding to `tear_pbt.h` for now. tear's browser host is not used (D-49 stands).
> - **Clock:** one clock per trial, the engine's; time is recorded input.
> - **A failure** shrinks to a small app, printed as `app.tsx` and `script.json`, and is pinned.
> - **Deleting a test:** only with a recorded planted-bug failure of the rule that replaces it.
> - **Not proven by generation,** and kept: pixel and tree parity, goldens, GPU and driver differences, real input, performance, startup, memory.
> - **Runs and version:** fixed seed per commit, dated seed nightly; `@anomaly/tear` pinned exactly.

D-18 is not edited. D-63 notes that for a generated test, D-18's "failure list before code" is the list of rules and planted bugs.

## 11. Open questions, each with a recommendation

**Q1. tear's browser host against D-49.**
- A. Do not use it. Drive Helium with our own CDP client from a tear host, on the page's virtual clock; measure its replay rate; gate nothing on it until it is 100%. **Recommended.**
- B. Allow `chrome-headless-shell` for tree-only tests. Changes D-49.
- C. No browser in tear; WASM in Bun is the only web host.

**Q2. Planted bugs in C++.**
- A. A CMake option `SCX_PLANTED_BUGS`, on in debug and asan presets only, with faults chosen by `SCX_PLANT_BUG=<name>`; `tools/lint/build-flags.test.ts` fails if a release preset defines it. **Recommended:** every rule is then re-proven on every commit.
- B. Plant by hand once per milestone and record it. No engine code, but the proof is never repeated.
- C. Plant only in TypeScript.

**Q3. C++ host library and C++ property binding.** Not now, with the reopen conditions of section 6. **Recommended.**

**Q4. The deletion rule** of section 7. **Recommended: accept it.**

**Q5. Exported pins and lint.** If `tear export` output does not pass Oxlint (unverified): keep tokens in `tear.pins.json` and replay them from one hand-written, linted test, since D-24 forbids suppressing rules. **Recommended** unless generated files are already exempt.

**Q6. How a shrunk app is printed.**
- A. TSX plus the script, and an op list when the failure is below JS. **Recommended:** TSX is what an app author would write, and the op list is what the decoder saw.
- B. The JSON spec only. Less work, harder to read.

**Q7. Interpreter app against bundling each generated app.**
- A. The interpreter every commit; printed TSX bundled nightly. **Recommended:** bundling per case would make each case cost a Babel and Bun build.
- B. Bundle every case. Tests compiled templates always, at a much higher cost per case (unmeasured).

**Q8. Budget and seeds** as in section 5: fixed seed and small counts per commit, dated seed and large counts nightly. **Recommended.** The alternative, a new seed per CI run, finds more but makes a red commit unrelated to its diff.

**Q9. `TEAR_DET` stays unset.** Turning it on injects tear's native shim into our processes, which is untested with V8 and Dawn. **Recommended: off.**

**Risks without a question:**

| Risk | Handling |
| --- | --- |
| tear is young: real releases 0.1.0 to 0.4.0, APIs change without shims, no Windows or macOS CI upstream. | Exact pin; printed apps as the durable pin form; report upstream bugs. |
| The generators become a large program with their own bugs. | They are linted and typed; coverage requirements and planted bugs test them; a printed app that does not type-check fails. |
| The first runs find many real failures at once and block M7. | Each is filed, pinned, and either fixed or marked with tear's `knownBug` and an issue, so runs keep exploring; the owner decides which block M7. |
| The per-commit suite grows slow. | Time reported at every milestone against the 4 minute target. |
| The drive mode hides a fault of the real windowed app. | T1 row 6, T4 row 1; windowed tests stay. |

## 12. What Rune does, and what this design takes from it (2026-12-20)

Rune does not use tear. Checked in `anomalyco/rune` (branch `dev`): no tear crate or package anywhere, and on 2026-12-16 it dropped its only property-testing dependency (`proptest`) for a small seeded harness of its own (`changelog/unreleased/2026-12-16-wave2-drop-proptest-ref.md`). Its testing practice is in `research/24-reference-renderer.md` and `research/14-research-determinism-verification.md`:

| Rune practice | Here |
| --- | --- |
| One structured generator drives every check; failures are minimized and saved; understood cases move to a `regressions/` folder that is replayed on every run. | The same shape, with tear doing generation, shrinking and replay (sections 3, 3.2; `tools/tear/pins/`). |
| Metamorphic relations, no oracle: integer translation, wrap in a no-op container, opacity-zero identity, full-viewport clip identity, reorder of disjoint groups, resize monotonicity of text. | Added to T2: `translate-invariant`, `wrap-invariant`, `invisible-changes-nothing`, `disjoint-order-free`. Text resize monotonicity waits for wrapping text. |
| Pixel comparison never uses an average; a per-channel cap and zero outlier pixels. | Same-process and same-machine comparisons are byte-exact already. Cross-machine comparisons use D-57 (at most 0.5% of pixels off by more than 2 levels): looser than Rune's zero outliers. Open question for the owner. |
| A CPU reference renderer, written independently of the shaders, compared with the GPU renderer on generated scenes (Vello's `cpu_gpu_differential` shape). It found a glyph sampling bug off by 83 levels. | Not in this design. The rules here prove consistency (two paths of our code agree), not that a picture is right (section 9). Open question for the owner. |
| Every-frame pixel stability checks for motion; perf by instruction count; app-level record and replay. | Motion arrives in a later phase; perf stays with `bench.test.ts`; replay is the script format and tear tokens. |
