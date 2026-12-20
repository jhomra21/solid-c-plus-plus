# tear in scx (D-62, D-63)

scx is a framework, so its tests generate apps and check rules that hold for every app. The design is
[plans/tear-adoption-design.md](../../plans/tear-adoption-design.md); this folder holds the tests. This file starts with the
T0 failure list, written before any code (D-18: for a generated test, the list of how the setup can go wrong).

## T0: install, wiring, the first rule

How the setup can go wrong, and the check for each. Every row has a name in brackets; the name is the title of a case, a script
step or a CI step that proves the row.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | tear works on one machine and not on another. [tear-everywhere] | The same test passes, fails on its plant and replays on Windows, the Mac (local run), `windows-latest` and `ubuntu-latest` (the WASM-only part). A platform where it does not is reported, not skipped. |
| 2 | The `tear` launcher needs Node. [bun-launcher] | Every script calls `bunx --bun tear` where the CLI is needed; the property tests run under `bun test`. |
| 3 | A tear release changes tokens or the API. [exact-pin] | `@anomaly/tear` is an exact devDependency (0.4.0, the npm `latest`); an upgrade is its own commit that reruns every plant. |
| 4 | Our Oxlint rules do not fit tear's API shape. [lint-clean] | The first test passes `bun run lint` with no suppression and no cast; otherwise stop and ask (D-24). |
| 5 | A test passes because it checks nothing. [plant-required] | `test:tear:plant` runs every test with its bug planted and requires a failure with the expected rule name. A test with no plant fails the script. |
| 6 | The value generator is written by hand and misses a prop. [coverage-names-all] | It is built from `schema/generated`; a coverage requirement names every prop and shorthand and fails the run when one never appeared; a case adds a prop to a copy of the schema and sees it generated. |
| 7 | tear exits 2 (nothing ran) or 3 and CI reads a pass. [exit-codes] | `tools/tear/run.ts` fails on every exit code but 0. |
| 8 | Failure files are committed, or lost on CI. [failure-files] | `.tear-failures/` is in `.gitignore`; CI uploads it and `artifacts/tear` when a step fails. |

## T1: the app generator, the printer, the mount rules

Written before the code (D-18). Rules: `valid-never-fails`, `layout-sane`, `backends-agree`, `replays-exactly` (trees), over generated apps: a flat node list (the spec) built from `schema/generated` and run by the `gen-app` bundle on the native host (`scx-app --drive`) and on the WebAssembly module in Bun. Rows 1 to 10 are the design's table (plans/tear-adoption-design.md, section 8); rows 11 to 20 are what else can fail. The name in brackets is the title of the case, rule or script step that proves the row.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | Generated apps are mostly trivial (one node, default styles). [coverage-shares] | `gen/app.test.ts` draws 2,000 specs and requires a share of each: depth of 3 or more, a clip, a transform, an absolute node, each text class, each primitive, a keyed node, two nodes with one key. The rules carry the same labels as `.cover(label, pct)`, so a run whose shares fall short fails. |
| 2 | The generator makes invalid apps, so `valid-never-fails` fails for the wrong reason. [valid-by-construction] | Every spec the generator makes, and every candidate it shrinks to, passes `validateSpec` (parents come before children, only `Text` has text, no text under a `View`) and every style value passes the call-site check of `props.ts`. A failure whose printed app does not type-check is a generator bug: [printed-typechecks] runs `tsc` over each printed plant app. |
| 3 | A failing app does not shrink to something readable. [plants-shrink-small] | For each plant the shrunk spec has at most 5 nodes; `run.ts plant` fails when it has more, and prints the shrunk `app.tsx` in its output. |
| 4 | The printer writes source that is not the app that failed. [printed-equals-interpreter] | The printed `app.tsx` is bundled and run on the WebAssembly module and its tree (ids included) must equal the interpreter's. It runs on every printed plant failure and in the nightly runner (50 apps). |
| 5 | The interpreter app has the bug, not the engine. [interpreter-is-small] | `gen-app` is one typed file of under 150 lines that only maps spec entries to `@scx/primitives`; plants are in engine and package code only; the printed app builds the same tree by the compiled-template path (row 4). The C++ builder path is T2 (`scx-gen`). |
| 6 | The drive mode is a second interpreter that drifts from `--script`. [drive-equals-script] | It feeds the same `ScriptMachine`; `tap.json` fed line by line gives the same stdout step lines, the same `--trace` file and the same tree as `--script tap.json` (`tools/e2e/drive.test.ts`). |
| 7 | A reply line is written before the frame work finished. [state-is-quiet] | After every step the `state` reply has `pendingBatch` false and no timer due (`nextTimer` is null or after `clock`); the host checks it on every case. |
| 8 | A failed case leaves `scx-app` running. [no-strays] | Hosts end their child on close, on a timeout and on an exception; the test run ends strays by process id as `dev-harness.ts` does and a final check lists any `scx-app` still alive. |
| 9 | Both backends share a bug and agree. [each-side-alone] | `valid-never-fails` and `layout-sane` check each backend alone (batch applied, no report, invariants, sane rects), before `backends-agree` compares them. |
| 10 | Cross-OS tree hashes differ for a real reason (float order, D-58). [tree-hashes-reported] | `fixtures/tree-hashes.json` holds the hash of the dump of each app of a fixed batch; the check is reported per app (which apps differ, on which OS) and a difference is a finding to investigate, not a tolerance to widen. |
| 11 | The spec reaches the native process changed (text with a lone surrogate, NUL, U+2028, quotes, a long string). [spec-transport] | The native host puts the spec in front of the bundle as one JSON string literal; a case sends every text class and compares the dump's text with the spec's, and with WebAssembly's. |
| 12 | The same bundle is not the same on both hosts (a standalone bundle meets the runtime layer on native). [one-bundle] | One standalone bundle built once per run is used by both hosts; `backends-agree` on the empty spec and on a one-node spec runs first and names the host that differs. |
| 13 | A native host call never returns and the property run hangs. [drive-timeout] | Each step has a limit (10 s); at the limit the host kills the child and the case fails with the step it was on. |
| 14 | The native binary is missing or has no planted bugs when a plant run needs it. [plant-binary] | `SCX_PLANT_BUG` with a build that has no plants exits 2 (engine/scx/README.md row 33), and the host reports the preset it looked for; a plant that no rule catches fails `test:tear:plant`. |
| 15 | The fixed seed is not the same on both OSes, so the same 100 cases are not run. [seed-fixed] | Every property is `seed: 1n`; the case count is printed per rule and the plant run replays the token twice (`--twice`) with the same error. |
| 16 | The spec carries a value the call-site check refuses (a color integer out of range). [color-range] | `packages/solid/src/props.ts` refuses an integer color outside 0 to 2^32 - 1 (D-61 Q5); the T0 generator's invalid class has it and `invalid-stops-at-call-site` covers it. |
| 17 | A tear step goes over the 4-minute target per OS unnoticed. [step-times] | `run.ts` prints the time of each step; the per-case cost of native and WebAssembly is measured and written to `artifacts/tear/t1/cost.json`; a total over the target is reported, not cut. |
| 18 | The CI job that has no native build (ubuntu, WebAssembly only) passes the native rules by not running them. [native-reported] | The rule's backend list is printed at the start of each run; a missing native binary is a `.cover("backend:native-missing", 0)`-style note in the output, never a silent skip, and the Windows and macOS jobs fail when it is missing. |
| 19 | A pinned counterexample (`.example`) of a found bug stops reproducing after a refactor. [pins-run] | Every pin in `tools/tear/pins/` is an `.example` of its rule, so `test:props` runs it on every commit. |
| 20 | The checks for the plant list run a stale bundle. [fresh-bundle] | The bundle is built in the test process from the sources, with the plant patch applied by a Bun plugin when `SCX_PLANT_BUG` names a TypeScript plant; the native runtime layer is not used for the app's code. |

## Layout

| Path | What it holds |
| --- | --- |
| `gen/` | The generators. `tables.ts` gathers the tables they read (`schema/generated`, `@scx/tokens`); `values.ts` makes valid and invalid values for a prop from its row; `shorthands.ts` makes arguments for a shorthand from its row; `writes.ts` makes the writes a rule uses and names every label a run must show (`coverageLabels`). `coverage.test.ts` is the check of the generators. |
| `hosts/scene.ts` | One engine and one element in this process: the WebAssembly module as `tools/web/node-run.ts` loads it (needs `bun run web:build`) with the real `@scx/solid` writer in front. |
| `props/*.prop.test.ts` | Property tests, under `bun test` with `@anomaly/tear/pbt/bun`. A test's title is its rule's name. |
| `models/`, `pins/` | Model tests (`*.tear.ts`, from T3) and pinned failures. Empty in T0. |
| `plants/` | Planted bugs for the TypeScript side: a source patch applied by `plants/preload.ts` when `SCX_PLANT_BUG=<name>` names it. The shipped code has no hook. |
| `run.ts` | The one entry for the scripts below. It fails on every exit code but 0. |

## Scripts

| Script | What it runs |
| --- | --- |
| `bun run test:tear` | `bunx --bun tear --version` (must be 0.4.0), `tear test` over `models/` when it has files, and `bun test tools/tear/gen` |
| `bun run test:props` | `bun test tools/tear/props`: every rule, 100 cases each, seed 1 |
| `bun run test:tear:plant` | Each plant: the rule fails with its own name and a token, the token fails the same way, and passes without the plant. A test with no plant fails the script. Output goes to `artifacts/tear/t0/`. |
| `bun run test:tear:nightly` | The rules with `PBT_PROFILE=nightly` (1,000 cases) and the date as the seed |

To see a failure without `run.ts`: `PBT_REPLAY=<token> bun test -t '<rule>` (with `SCX_PLANT_BUG=<name>` and `--preload ./tools/tear/plants/preload.ts` for a plant).

## Adding to the generators

A new prop, shorthand or token is covered by adding it to `schema/*.json` and running `bun run schema`: the generators read the generated tables and the coverage requirement names the new label. A new rule gets a plant in `plants/plants.ts` before it is committed.

## What the first rule found

`invalid-stops-at-call-site` failed on the unmodified code three times before the first commit of the rule; each is fixed in `packages/solid/src/props.ts` and pinned as an `.example` of the rule (the output of the first is `artifacts/tear/t0/found-before-fix.txt`):

1. An invalid entry after a valid style threw after `writeStyleChanges` had written an `unset` (`size: [0, 0]`, then `width: NaN`): the batch held an op for a write that threw.
2. A prop with no `min` or `max` accepted a number up to the largest float32; the engine's range for no limit is 1e30 (`kNoLimit`), so the decoder refused the batch (`width: 3.4e38` as a valid value; `6.8e38` became infinity).
3. A u32 prop took a fraction (`clip: 0.5`) and wrote its floor.

An integer color outside 0 to 2^32 - 1 used to be wrapped by `>>> 0`. T1 (row [color-range]) makes `colorBits` refuse it (D-61 Q5), adds such integers to the invalid class of the color generator, and pins two of them as `.example`s of `invalid-stops-at-call-site`.

## T0 results (Windows 11, Bun 1.4.4, tear 0.4.0, local)

| # | Result |
| --- | --- |
| 1 [tear-everywhere] | Windows: pass, plant fails, replays. `windows-latest`, `macos-latest` and `ubuntu-latest`: the CI run of this branch (the push that adds this file reports it). No local Mac run. |
| 2 [bun-launcher] | pass: `bunx --bun tear --version` prints 0.4.0 before every `test:tear`; the properties run under `bun test`. |
| 3 [exact-pin] | pass: `"@anomaly/tear": "0.4.0"`, which npm `latest` was on 2026-12-20. |
| 4 [lint-clean] | pass: `bun run lint` exit 0 with no suppression and no cast; tear's API needed neither. |
| 5 [plant-required] | pass: two plants (`explicit-max-ignored` fails `invalid-stops-at-call-site`, `min-bound-exclusive` fails `valid-writes-apply`); `run.ts plant` fails for a test with no plant. |
| 6 [coverage-names-all] | pass: 63 props, 18 shorthands and 14 tokens give 176 labels (each prop and shorthand valid and invalid, each token), each seen by `.cover(label, 0)` in the rules and by `coverage.test.ts` in 6,000 draws; a copy of the schema with four added props generates them within their bounds; a label that never appears fails the run. |
| 7 [exit-codes] | pass: `run.ts` ends the script on every code but 0 and names what tear's 1, 2 and 3 mean. |
| 8 [failure-files] | pass: `.tear-failures/` is in `.gitignore`; CI uploads it and `artifacts/tear` when a step fails. |
