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

Not generated, and open: an integer color outside 0 to 2^32 - 1 is wrapped by `>>> 0` instead of refused. The design does not list it as invalid, so the owner decides.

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
