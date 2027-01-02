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
| 5 | The interpreter app has the bug, not the engine. [interpreter-is-small] | `gen-app` is one typed file of under 150 lines that only maps spec entries to `@scx/primitives` (T2: the signals an edit writes are in `app/edit-store.ts`, which has no tree logic); plants are in engine and package code only; the printed app builds the same tree by the compiled-template path (row 4). The C++ builder path is T2 (`scx-gen`). |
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

## T2: edits, pixels and hits on generated apps

Written before the code (D-18). Rules: `edits-equal-fresh`, `retained-equals-full`, `paint-props-move-nothing`, `absolute-is-independent`, `clip-holds`, `hit-agrees-with-boxes`, `nothing-left-behind`, and `backends-agree` extended to the C++ runner (`scx-gen`). Rows 1 to 7 are the design's table (plans/tear-adoption-design.md, section 8, T2); rows 8 to 24 are what else can fail. The new C++ (the `snap` and `hit` drive steps, `scx-gen`, `handlers` in `state`) has its own list in engine/scx/README.md, rows 36 to 60. The name in brackets is the title of the case, rule or script step that proves the row.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | Pixel cases start a GPU each and take minutes. [one-device] | One `scx-app --drive` (or `scx-gen --drive`) process per case keeps its device across every `snap` of that case; `cost.ts` measures one snapshot inside such a process (first and following) and the per-commit pixel case count is set from it and printed; `tools/e2e/drive.test.ts [snap-one-device]` shows one adapter line for many snaps. |
| 2 | The "full repaint" snapshot reuses the kept frame after all. [path-honest] | The `snap` reply says which path ran (`damage`: whole, incremental or full; `batch`: rebuilt, patched, reused or none), read from the renderer after the draw. A `cold` snap must say whole damage and, with batching on, a rebuilt batch, or the rule fails. |
| 3 | The flat-colour hit check passes because every node has one colour. [flat-colours] | The flat mode gives every node a distinct opaque fill, no text, shadow, border, gradient or opacity; a case with two equal fills is discarded (and counted), and the rule requires that colours differ across the nodes of each case it checks. |
| 4 | Edits never make a keyed move, a slot reuse or a reparent. [edit-coverage] | Coverage labels `edit:move-keyed`, `edit:slot-reuse` (a node removed and another inserted under the same parent, so the engine can reuse the slot), `edit:reparent`, `edit:reorder`, `edit:swap`, `edit:style-unset`, `edit:text`, `edit:toggle`, each with a stated share of the cases, on every rule that draws edits. |
| 5 | The "fresh" engine shares state with the one under test. [fresh-is-fresh] | A new process (native) or a new WebAssembly engine and a new module instance of the bundle (wasm) per comparison; the fresh side is never the one the edits ran on. |
| 6 | `scx-gen` and `gen-app` read the spec differently. [one-schema] | One spec type (`gen/spec.ts`: `nodes` and `edits`) written once as JSON; both runners read that file's schema, `scx-gen` refuses an unknown member, and `backends-agree` compares all sides, ids stripped (the C++ builder creates a parent after its children, Solid before: ids differ by design). |
| 7 | A pixel difference is driver noise, not a bug. [same-process-exact] | Every pixel comparison is between two snapshots of one process on one adapter, so it is byte-exact by construction; nothing here compares across machines or adapters. |
| 8 | The edit generator makes an edit that names a node that is not there, or shrinks to one. [edits-valid-by-construction] | An edit is drawn as raw selectors (numbers); `resolveEdits` turns them into concrete edits (paths) against the model as it is after the edits before it, so every drawn list and every shrunk list resolves; `gen/edits.test.ts` applies 2,000 lists and requires that each concrete edit applies and the result passes `validateSpec`. An edit that cannot apply (a remove with only the root left) resolves to no edit and is counted. |
| 9 | The three implementations of an edit (the pure model, the Solid store in `gen-app`, the C++ state in `scx-gen`) differ, and the rule blames the engine. [edit-models-agree] | The failure message of `edits-equal-fresh` first says whether the sides with edits agree with each other; `gen/edits.test.ts` compares the pure model's final spec, printed and mounted fresh, with every runner; a disagreement among runners that all differ from the model is the model's bug. |
| 10 | The retained snapshot has no kept frame, so both snapshots are whole and equal trivially. [retained-not-trivial] | The rule takes a snapshot before the edits (the kept frame), then edits, then the retained snapshot; the reply must say `kept` and a damage of incremental or full, with a coverage label `snap:retained-incremental` (and `snap:batch-patched` or `snap:batch-reused`) that a stated share of cases show. |
| 11 | Small scenes never batch (the batcher needs 256 draw runs), so the reuse and patch paths are never run. [batch-forced] | Native children of pixel rules run with `SCX_BATCH=on`, which forces batching for every frame; the labels above prove the paths ran. |
| 12 | Generated pictures are blank, so any two are equal. [non-blank-pictures] | Coverage labels `pixels:non-clear` (a snapshot with a pixel that is not the clear colour, from the `colors` samples and the raw file) and `pixels:changed-by-edit` (retained snapshot differs from the one before the edits), each with a stated share. |
| 13 | Culling on and off give the same bytes because nothing is off the window. [culling-matters] | Coverage label `paint:offscreen-node` (a node whose window box is outside the viewport) with a stated share; the `cull:false` snapshot is compared in every pixel case. |
| 14 | The damage checking mode is off in a pixel case. [checking-mode-on] | Every native child of `pixels` and `hits` runs with `SCX_DAMAGE_CHECK=1`; the reply of a `snap` that the mode failed is an `error` line with its message, which fails the rule with the message. |
| 15 | Hit points never touch a box edge, so half-open boundaries are never tried. [hit-edges] | The hit generator draws centres, each edge, one float step inside and outside each edge, the corners and random points; coverage label `hit:edge`. |
| 16 | The hit rule's window boxes are a second implementation of the transform maths, and are wrong the same way as the engine. [box-formula-checked] | The rule reads rects and transform props from the dump and applies the documented formula of engine/tree/include/scx/tree/transform.h (about 15 lines); the flat-colour pixel check is independent of it, so a wrong formula shows as a disagreement between the boxes and the pixels on a tree the engine draws correctly, and `hits.prop.test.ts` has a case that checks the formula on a fixed scaled and translated tree against `--script` `assert` with `window: true`. |
| 17 | `paint-props-move-nothing` compares nothing because the changed prop is a layout prop. [paint-props-from-schema] | The prop list is the rows of `props.json` whose `layout` is false (read from `schema/generated`), minus the props that change what is drawn but are not paint props of a node (`key`); a coverage label per prop (`paint-prop:<name>`) fails the run when one never appeared, and a plant that makes a paint prop move a rect must be caught. |
| 18 | `absolute-is-independent` moves a node it is not allowed to move because the generator put the absolute node in a row with a `gap` or `justify`. [absolute-out-of-flow] | An absolute sibling is out of flow by definition (D-61 shorthand `absolute`); the rule adds, removes and reorders absolute siblings under one parent and requires every non-absolute node of the whole tree, and the parent, to keep its rect (window box), and `--scale` and the op buffer size (`--op-words`) to change no rect. |
| 19 | The clip rule compares pictures that differ for a reason other than the child (layout moved, an anti-aliased edge). [clip-fixed-box] | The clipping node has a fixed size and an in-flow place that the removal of its subtree does not change; the child is removed by an edit, the compared region is the outside of the clip's window box grown by 2 px, and the rule checks that the box did not move between the two snapshots. |
| 20 | `nothing-left-behind` counts nothing because the app still holds a node. [left-behind-counts] | After the edits, one edit removes every child of the root (the root is the window's own node); the `state` counts (`nodes`, `timers`, `listeners`) must equal those of the empty app (the spec's root alone), which the rule reads from a fresh process of the root alone. |
| 21 | Spec text reaches `scx-gen` changed. [text-transport-cpp] | The host writes the spec for `scx-gen` with every string made well formed (a lone surrogate becomes U+FFFD, which is what the JavaScript writer sends the engine, utf8.ts); NUL stays. A case sends every text class to `scx-gen` and compares the dump's text with the spec's. |
| 22 | A tear step goes over the 4-minute target per OS. [step-times] | `run.ts` prints every step's time; `cost.ts` writes per-case costs for each side and for a snapshot to `artifacts/tear/t2/cost.json`; the pixel case count is set from it; a total over target is reported with a proposal, not cut. |
| 23 | A plant is caught by the wrong rule, or by none, or does not shrink small. [plants-t2] | Each rule has a plant (TypeScript through `SCX_PLANT_BUG` and the plugin, or C++ through `SCX_PLANTED_BUGS`); `test:tear:plant` requires the rule's own name, a replaying token and a shrunk app of at most 5 nodes plus the usage, and prints both. |
| 24 | The sanitizer job cannot run the JavaScript apps, so the C++ edit path is never run under ASan. [asan-gen] | `scx-gen` is a target of `tools/build/asan.ts` and `tools/e2e/gen.test.ts` runs fixed specs with edits, snapshots and hits under it. |

### Planted bugs of T2 (before the code)

| Rule | Plant | Where |
| --- | --- | --- |
| `edits-equal-fresh` | `reconcile-slot-reuse`: when a keyed child is removed and another is inserted in one update, the reconciler matches the new one to the dead one's slot and keeps its old props (the real fault class of a reconciler that reuses a slot) | C++ (`engine/tree/src/reconcile.cc`) |
| `retained-equals-full` | `stale-paint-mark`: a change of a prop writes no paint mark, so incremental damage and batch patching miss it (the M6 class: damage not forgotten or marks not written) | C++ (`engine/tree`) |
| `paint-props-move-nothing` | `opacity-moves-layout`: a node with opacity under 1 gets a margin of 1 point | C++ (`engine/tree/src/layout.cc`) |
| `absolute-is-independent` | `absolute-takes-flow`: an absolute child adds its width to its parent's content in a row | C++ (layout) |
| `clip-holds` | `clip-ignored-for-text`: a text under a clip is drawn without the clip | C++ (`engine/tree/src/paint.cc`) |
| `hit-agrees-with-boxes` | `hit-right-edge-inclusive`: the hit test takes the right and bottom edges | C++ (`engine/tree/src/hit_test.cc`) |
| `nothing-left-behind` | `remove-keeps-node`: the renderer's remove does not send the destroy op | TypeScript (`packages/solid/src`) |
| `backends-agree` (C++ runner) | `builder-text-key-dropped`: the builder drops a text element's key | C++ (`engine/tree/src/builder.cc`) |

The list is the plan; the results section below says which plant each rule really uses if one had to change.

### T2, metamorphic rules (added scope, D-63; Rune's renderer tests, research/24 and 14)

Four rules that need no oracle: the engine is compared with itself after a change that must change nothing, or must move everything by a known amount. Written before the code, as for the rules above. Every comparison reports the largest channel difference and the count of pixels that differ, never an average, and needs byte equality: all the pictures of one case come from one `scx-app` process (one device, one glyph atlas).

| # | What could go wrong in the rule (so it proves nothing, or fails for a reason that is not the engine) | The guard |
|---|---|---|
| M1 | The two pictures come from two processes, and a driver's noise reads as an engine bug. | [one-process] The pictures of a case are the mount and the edits of one app, snapped in turn. |
| M2 | The picture is compared with an average, or with a tolerance, and a one-level difference passes. | [no-average] `compare()` reports the max channel delta and the count; both must be 0. |
| M3 | Pictures are drawn on the retained path in one and the whole path in the other, and the difference is the retained path's. | [cold-both] Every picture is a cold snapshot. |
| M4 | The pictures are blank, so any engine passes. | [pictures-have-content] Every box has a fill and a size; the share of cases whose first picture has a pixel that is not the corner colour is counted and must be at least 80%. |
| M5 | translate-invariant: the scene is a random tree, where nobody knows the footprint of the subtree or what it overlaps. | [scene-known] The scene is built here from generated numbers, not drawn from the app generator: a clipped box of known size (so its footprint is its box), kept in the left 190 px, and an optional static box in the right part. |
| M6 | translate-invariant: the strip that moved in from off the viewport is compared with something, and it is new content. | [shifted-region-only] Only pixels whose source and destination are both in the viewport are compared. |
| M7 | translate-invariant: the translate moves a layout box (a translate is not layout). | [translate-not-layout] The boxes after the edit equal the boxes before. |
| M8 | translate-invariant: a whole-pixel move of fractional geometry is not exact in float, and an honest engine fails. | [float-exact] If an honest engine fails, the report says so and the rule is not loosened; the shift is a whole number of logical pixels at scale 1. |
| M9 | wrap-invariant: the wrapper changes layout, and it reads as an engine bug. | [wrap-flows-nothing] The wrapped box is absolute, so it is out of the flow; the wrapper is the first child of the root, with no style, and has no size. |
| M10 | wrap-invariant: the wrapper's own box is in the boxes after and the rule says a box was added. | [wrapper-box-excluded] The wrapper is the second box of the dump (ids are new after a move); that box is left out. |
| M11 | wrap-invariant: opacity 1 is set on a node that has an opacity. | [opacity-one-is-noop] The box has no opacity entry. |
| M12 | invisible-changes-nothing: the invisible node is in the flow and moves its neighbours. | [invisible-is-absolute] The added nodes are absolute. |
| M13 | invisible-changes-nothing: the viewport clip is smaller than the viewport and cuts something. | [stage-is-viewport] The boxes sit in a stage of exactly the viewport's size (320 x 200), and the clip is set on the stage. |
| M14 | disjoint-order-free: the children's boxes overlap, so their order is the picture. | [disjoint-by-clip] Each child is a clipped box in a cell of its own of a 4 x 3 grid; what is inside cannot leave it. |
| M15 | disjoint-order-free: the reorder leaves the order as it was (two children rotated, then reversed, is the start again). | [order-moves] At least three children; a rotation, then a reversal. |
| M16 | A rule's planted bug is not caught because the generator seldom builds the scene it needs. | [plant-seen] Each rule has a plant seen failing, shrunk and replayed (the plant table below). |
| M17 | The four rules push the commit's tear time past the budget. | [budget] 12 cases a rule; the step times are reported below and the proposal for the nightly profile follows them. |

Planted bugs: `translate-half-pixel` (translate-invariant), `wrapper-shifts-child` (wrap-invariant), `zero-opacity-paints` (invisible-changes-nothing), `later-siblings-fade` (disjoint-order-free).

### T2 results

Measured on Windows (debug build, NVIDIA RTX 5070 Ti, D3D11) unless a column says CI. Every number is from a command run on this tree; the CI numbers are in the pull request.

**Deviations from the table above** (each is a row whose check is weaker or different than written; none was cut silently):

- Row 1: one `scx-app --drive` child per pixel case, with one device for all its snapshots; not one process across cases. A case starts a child (about 0.3 s); the snapshots inside it cost 150 ms each.
- Row 3 (flat colours) is not implemented. `hit-agrees-with-boxes` compares the engine's hit with a model over the dumped rects (document order reversed, a clip cuts what is outside its box, a Text has nothing below it), not with pixels. Apps with a transform entry are skipped, so the transform maths is not covered by this rule (row 16 is therefore also not implemented as written). The hit points are the integer pixels at and next to each edge of each box, with the points next to a non-integer edge left out.
- Rows 10, 12, 13: no `snap:*` or `pixels:*` coverage labels. The rule counts cases itself (`tools/tear/props/pixels.prop.test.ts`) and fails the run below 50% non-blank pictures and 30% of cases with a kept incremental frame; culling on and off is compared on every case, but there is no label for a node outside the window.
- Row 17: the paint props are four fixed ones (opacity, fill, radius, borderColor), not every paint prop of the schema.
- Row 18: one absolute node is added as the first child of the root; adding, removing and reordering absolute siblings is not done. `--scale 2` and `--op-words 1024` are compared.
- Row 19: the clip rule compares two specs with the same fixed box and a Text that hangs out of its right side, with 1 to 8 more letters past the edge. It does not remove a subtree by an edit.
- Row 20: the rule inserts one to four nodes and then removes them again (an `undo` edit), and compares the `nodes`, `timers`, `listeners` and `handlers` counts and the tree with the start; it does not remove every child.
- Rows 4, 8, 9: the labels are `edit:keyed-move`, `edit:reparent`, `edit:slot-reuse` and one per operation; `gen/edits.test.ts` checks their shares, that every drawn list resolves to valid states, and that `scx-gen` gets one tree per resolved edit.
- The edits reach `scx-gen` as timers, one millisecond apart, each showing the next full tree; the reconciler works out the operations from the two trees. They do not reach it as edit operations. The JS apps get concrete edits through `scxNextEdit()`.
- The empty-text node: the C++ builder makes a `text_node` for `""`, the Solid app does not. `normalized()` removes empty text nodes and ids before trees are compared; the real trees differ there.
- Rows of engine/scx/README.md (36 to 60) with a test: 36 to 40, 42 (same hash with `cull` false; not the far-off node case), 45 to 50 (a missing, a malformed, a unknown-member and a bad-parent spec), 54, 55, 56 (`scx-gen` and `gen.test.ts` are in `test:asan`) and 39 (a file of each padding length through `scx-gen --sha256`). Not tested as written: 41 (a one-fill change replying `patched`; no case has shown `patched`, only whole, incremental, full and rebuilt, reused), 43 (a failed damage check is seen only through the plant `stale-paint-mark`), 44 and 60 (the snapshot cost comes from the pixel rule, `artifacts/tear/t2/cost.json`; there is no `scx-gen` cost case), 51 to 53, 57 to 59.
- The apps of the edit rules have a key on at most one node, because the C++ reconciler refuses two siblings with one key.


## T3: input and timers on generated apps

Written before the code (D-18). Model tests, not properties, because what can be tapped, removed or cleared depends on what the app shows now: `models/input.tear.ts` (taps and handlers) and `models/timers.tear.ts` (timers). Rows 1 to 4 are the design's table (plans/tear-adoption-design.md, section 8, T3); rows 5 to 24 are what else can fail. The name in brackets is the title of the assertion, case or script step that proves the row. Every model assertion has a name (tear's failure identity) and the rules are checked only at step boundaries, in `reply`, from what the host returned for the step.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | The order check rebuilds the timer queue in the test. [order-from-log] | The test never models a queue. The app logs, at the moment each callback starts, `performance.now()` and the position in its own log where that timer was armed (its `set` line, or its previous `fire` line for an interval). The rule only requires that the `fire` lines, in the order the app wrote them, are strictly increasing in (time, arming position). Review item: the rule reads no engine state. |
| 2 | Two timers never collide, or taps never hit a node that was just removed. [coverage-t3] | `cover` labels of the model, each with a stated minimum: `timer:tie` (two timers due at one time), `timer:zero-delay`, `timer:interval`, `timer:clear-live`, `timer:clear-unknown`, `timer:set-in-callback`, `timer:clear-in-callback`, `tap:on-removed` (a down, the node removed, an up), `tap:press-ends-elsewhere`, `tap:overlap` (the point is inside two boxes), `tap:burst`, `handler:<each of the closed set>`. A label no run showed fails the run. |
| 3 | JavaScriptCore fails for the known promise-order reason (D-44). [step-boundaries] | Every rule is read after a step, never inside one; the app uses no promise, so the order the engines drain them in cannot show; the pinned case `[promise-timer-interleave]` stays in `timers.test.ts`. |
| 4 | The WebAssembly `VirtualClock` and `timers.cc` disagree and the model blames the app. [backends-named] | One trial drives every backend of the machine (WebAssembly in-process, native V8 and, on the Mac, native JavaScriptCore) with the same action. Each rule is asserted per backend first, with the backend's name in the message; then `backends-agree` compares the tree hash, the step's log (without the engines' own ids), the clock and the pending timer count and names the backends that differ. |
| 5 | The app's log loses or reorders lines on the way out (native prints it on stdout between the reply lines). [log-is-total] | Every line carries a running number; a gap or a repeat fails `log-total`, and the native and WebAssembly logs of one step must be equal as lists. |
| 6 | The log is read before the step's work is done (a line still in the pipe). [log-after-reply] | The log is read after the step's reply line, then one more `state` step, whose reply comes after every line the app printed before it. |
| 7 | A command to the app is never run (the call name does not resolve on one engine). [command-ran] | Every command (`scxDo.<name>`: set, clear, remove, now) writes a `cmd` line first; the host fails the step when the line is missing, and the call step's own error (an unresolved name) is a failure, never a skip. |
| 8 | The expected handler is computed by a second hit test. [hit-from-boxes] | The expected node is the one the boxes say (the dumped rects, applying the engine's order and the clip rule, as `hit-agrees-with-boxes` does; one function, shared), then the nearest Pressable up from it; the engine is never asked for it, so a disagreement is the engine's. |
| 9 | A tap point is outside every node, on an edge, or in an overlap, but the generator only draws centres. [tap-points] | Points are chosen from the boxes of the snapshot: the centre, each corner pixel, one pixel past each edge, a point of two overlapping boxes, a point outside every box, and the centre of another node; `tap:overlap` and `tap:off-node` are in the cover list. |
| 10 | A node removed between the down and the up still gets the press. [removed-between] | The model has `down`, `remove` and `up` as separate actions; the press runs only when the node the up lands on is the node the down landed on and is alive, so the expected result of a removed target is no handler at all, and the log must have none. |
| 11 | A removed node's handler runs after the removal, in the same burst. [removed-never-runs] | No `press` line of a node after the `removed` line of that node, in any step; in a burst the first removal ends the node's presses. |
| 12 | A handler that removes its own node, or a sibling, leaves the engine with a hole (a record for a gone node). [handler-removes] | `remove-self` and `remove-sibling` are in the closed set; the next steps tap the same points, and `nothing is hit that is gone` is the rule above. |
| 13 | A throwing handler is reported twice, or never, or stops the app. [throw-once] | The step's reports (native `state.errors`; WebAssembly the throws seen by the dispatch wrapper) grow by exactly 1 for a dispatch that had throws (the other throws of that dispatch are logged to the console by events.ts, not reported again), and by 1 for each throwing timer call; later steps still run handlers. |
| 14 | A timer fires early. [never-early] | Each `fire` line's time is at least its arming line's time plus the delay it asked for. |
| 15 | A cleared timer fires. [cleared-never-fires] | After a `clear` line of an id that was live, no `fire` line has that id; this includes the interval that clears itself and a timer cleared by another timer's callback. |
| 16 | A timer due now is left overdue after a wait. [nothing-overdue] | After a wait step the engine's `nextTimer` is null or later than the clock; on WebAssembly, the clock's next due time. The count of timers pending equals the count the log implies (sets, minus fired timeouts, minus clears of live ids) on native. |
| 17 | `performance.now` is not the clock the timers run on. [clock-is-driven] | The clock grows by exactly the milliseconds waited; a `now` probe line equals the clock of that step; every logged time lies between the clock before and the clock after the step. |
| 18 | An idle step enters JS. [idle-no-js] | A step in which no timer is due, no press record is made and no command is sent leaves the native `jsEntries` unchanged (a new field of the `state` reply, engine/scx README rows 61 to 63) and the WebAssembly callback count unchanged. |
| 19 | Clearing an unknown id changes something. [clear-unknown] | The pending count and the log of fires are the same as without the clear. |
| 20 | A trial leaves a `scx-app` running. [no-strays-model] | The host closes every child at the end of the trial and when a step throws; the child also ends when its stdin ends (the drive loop ends at end of input), so a killed model process leaves none; `run.ts` counts `scx-app` processes before and after the model step and fails on a difference. |
| 21 | The model process runs in `tools/tear/models`, so the binaries and the site are not found. [model-cwd] | The model files change to the repository root before they load a host, and a missing binary or site is the host's own message (the preset and `bun run build`). |
| 22 | A TypeScript plant does not reach the model process, so the plant run passes. [plant-reaches-model] | `models/bunfig.toml` preloads `plants/preload.ts`, which throws when a plant's patch matches no text; the plant run requires the failure's name and a token. |
| 23 | A plant is not found in the per-commit run count, and a plant that is found by luck once is not a proof. [plants-t3] | Each rule has a plant (TypeScript or C++); the plant run uses the same 50 runs and seed 1 as the commit, requires the rule's own assertion name, a `tpbt1_` token that fails the same way, and that the token passes without the plant; a plant that needs more runs is `nightly` with the reason, and is proven by the nightly run. |
| 24 | The two models and the existing tear steps push a commit over 4 minutes per OS. [budget-t3] | `run.ts` prints the time of each model; the numbers are in the results below, with a proposal if over. |
| 25 | A model run fails with `describe (id 1): host timed out after 10s`, and nothing says how far the host got (seen three times on Windows CI, cause not fully known). [describe-says-where] | The host that answers `describe` prints a line to stderr when its code starts, one when the files of the model and its imports are read and the first of them runs (`hosts/describe-loaded.ts`), and one when all have run (`hosts/describe-note.ts`); tear shows them under `host output` when it fails. No line: the process did not get to run code. One line: it was still reading. Two: a file was running. The limit is tear's and stays. The second case (2026-12-30, run 52843425510) had one line, before the second one existed. The third (2027-01-02, run 53321214997, first attempt) had all: 6.1 s of reading, the model imported 6.6 s after the start, and no answer at 10 s. So slow reads are a part of it, although the first import on another fresh runner took 0.1 s (run 52860425823), and 450 starts on the PC, three at a time, had no timeout. |
| 26 | The work before `describe` grows and nobody notices. [describe-is-imports] | `describe` only imports the model file. Babel, the largest import, is loaded when a bundle is first built (`packages/solid/bundle.ts`), which is after `describe`. |

### Rules and what proves each (T3)

Timers: `timer-order`, `never-early`, `cleared-never-fires`, `nothing-overdue`, `clock-is-driven`, `idle-no-js`, `pending-count`. Input: `press-is-the-hit` (a tap runs exactly the handler of the node the boxes say was hit, or none), `removed-never-runs`, `throw-once`, `app-keeps-running`. Both: `log-total`, `command-ran`, `backends-agree`.

### Planted bugs of T3 (before the code)

| Rule | Plant | Where |
| --- | --- | --- |
| `timer-order` | `timer-tie-reversed`: of two timers due together the later-created one runs first | C++ (`engine/runtime/src/timers.cc`) |
| `never-early` | `timer-early`: a timer is due one millisecond before its delay | C++ (`timers.cc`) |
| `cleared-never-fires` | `clear-interval-ignored`: clearInterval does not remove an interval | C++ (`timers.cc`) |
| `nothing-overdue` | `overdue-at-now`: a timer due exactly now waits for the next pass | C++ (`timers.cc`) |
| `clock-is-driven` | `now-off-by-one`: `performance.now` reads the clock plus one | C++ (`timers.cc`) |
| `idle-no-js` | `idle-enters-js`: a wait that runs no timer still calls the app's frame hook | C++ (`engine/js-host/src/session.cc`) |
| `press-is-the-hit` | `press-to-parent`: the press goes to the parent of the pressed node | TypeScript (`packages/solid/src/events.ts`) |
| `removed-never-runs` | `removed-handler-runs`: the delivery does not check that the node is still in the tree | TypeScript (`events.ts`) |
| `throw-once` | `throw-reported-twice`: every failed handler is reported, not only the first of a dispatch | TypeScript (`events.ts`) |
| `backends-agree` | `wasm-clock-tie`: the WebAssembly clock runs a tie in the other order (changed in the code, see T3 results: `wasm-no-nesting-clamp`, since T5 part 3 `wasm-nesting-clamp-differs`) | TypeScript (`engine/wasm/web/virtual-clock.ts`) |

The list is the plan; the results section says which plant each rule really uses where it changed.

## T4: reloads on generated apps

Written before the code (D-18). Rule: `reload-leaves-nothing`, as a model test on `scx-app --dev --drive` (`models/reload.tear.ts`), reloading between generated apps on every native backend this machine has (V8; JavaScriptCore on the Mac). Rows 1 to 5 are the design's table (plans/tear-adoption-design.md, section 8, T4); rows 6 to 26 are what else can fail. The new C++ (`reload-check`, the headless `DevWatch`, the reload reply's `paint`, the plants) has its own list in engine/scx/README.md, rows 64 to 78. The name in brackets is the title of the assertion, case, coverage label or script step that proves the row.

What the rule says, in parts (each part is a message tag of the assertion `reload-leaves-nothing`, and each has a plant): after a reload into app B, whatever happened in A (taps, a press held down, timers, a snapshot, edits):

- `tree-equals-fresh`: B's tree, ids included, equals the tree of a fresh process that runs B and was given the same steps since;
- `counts-equal-fresh`: the pending-timer count, the next timer (relative to the clock), the listener count, the node count and the error count equal that fresh process's;
- `no-old-callbacks`: A writes its tag in every line it logs; no line with A's tag appears after the reload, also after the clock passed every timer A had armed;
- `events-equal-fresh`: the same steps give B and the fresh process the same log (presses, fires, the times) and the same tree, so no press, timer or record of A reaches B;
- `paint-detached`: the frame renderer no longer points at A's document after the reload and before the next frame;
- `failed-keeps-a`: a reload that fails (syntax error, a top-level throw, a bundle written half, a loop) leaves A's tree hash unchanged, A's timers and listeners as they were, one report, and A keeps working: the steps after it give what a process that never saw the failed bundle gives.

How the setup can go wrong, and the check for each:

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | `reload-check` takes another path than the window's deadline. [one-function] | Both call `dev_poll` (engine/scx/src/dev_reload.cc); `tools/e2e/drive.test.ts [reload-check-shared]` reads both sources and requires one definition and one call from each of `windowed_run.cc` and `headless_run.cc`, and the windowed `dev.test.ts` rows that stay still pass. |
| 2 | The model never makes a failed reload, or a reload after input. [coverage-t4] | `cover` labels, each with a stated least share of the trials: `reload:ok`, `reload:failed`, `reload:input-then-reload` (a tap, or a press held down, before the reload), `reload:timer-live` (a timer of A is pending when the reload runs), `reload:half-written`, `reload:syntax-error`, `reload:top-level-throw`, `reload:loop` (V8 only), `reload:snap-before` (a snapshot, so a renderer exists), `reload:held-across`, `reload:chain` (two successful reloads in a row). A label no run showed fails the run. |
| 3 | The planted bug (the real M6 one: `RetainedPaint` not detached) crashes only sometimes. [paint-plant-found] | The plant is caught by the reload reply's `paint` ("stale": the renderer still holds a document that is not the app's), which does not depend on a crash; the plant run uses the same 50 runs and seed 1 as the commit, and the README results show it caught 20 runs in a row. |
| 4 | A half-written bundle is never really half-written. [partial-bundle-seen] | The reload generator writes a prefix of the bundle directly (no `BundleSink`, no rename); the `reload-check` reply carries `bundleBytes`, the size the host read, and the model requires it to equal the prefix's length and to be less than the whole bundle's; the prefix is chosen so that the JavaScript parser refuses it (a prefix that parses is a different, valid app). |
| 5 | JavaScriptCore has no watchdog. [loop-skipped-jsc] | A looping bundle is sent to V8 hosts only (`SCX_WATCHDOG_MS=300`); a JavaScriptCore host does not run it, prints `skipped: reload:loop on native-jsc: no watchdog (D-44)` once and counts as having kept A, as `dev.test.ts` row 22 skips row 7 there. |
| 6 | A direct write is not seen as a change (same size, same modification time within one clock tick), so the model thinks a reload ran. [stamp-changes] | The generator sets each written file's modification time strictly later than the one before, as `BundleSink` does; the reply's `status` for a written bundle must not be `unchanged`, and a `reload-check` with no write must be `unchanged` and leave `state` as it was. |
| 7 | The fresh process and the reloaded one differ only by the clock (B arms nothing at load, but A had run for T ms). [clock-aligned] | The fresh process is given a `wait` of the reloaded process's clock before its first compared step, so `performance.now()` equals; B arms no timer at load, so the wait runs nothing. |
| 8 | A's marker is confused with B's (the same spec gives the same lines). [tag-per-bundle] | Each bundle has its own tag (`scxLaunch.app`, written into every log line as `app`); A, B and a later C never share one even when their specs are equal. |
| 9 | A's late lines are still in the pipe when the rule looks. [barrier-both-sides] | The console is read through a marker call before the reload and again through one after it (as the T3 view does), then after a `drain` step that moves the clock past every timer A armed (1,000 ms is longer than any delay or nesting the generators make). |
| 10 | A reload that "worked" because the bundle was never read (the process answers `reloaded` and shows the old tree). [bundle-is-read] | The generated B differs from A in its tag, which is in the tree's keys and the log; `tree-equals-fresh` compares with a fresh process of the file as written; the plant `reload-runs-old-bundle` must be caught. |
| 11 | The error count of A's throwing handlers leaks into B's run (the exit status would be 1 for a bug that is gone). [errors-reset] | `counts-equal-fresh` includes the error count; the generated apps have handlers that throw (the closed set of T3). |
| 12 | A press held down across the reload gives B an event. [held-across] | `down` before the reload, `up` after it, on both the reloaded and the fresh process (which never saw the down): the logs must be equal. |
| 13 | A failed reload changes something though it reports `kept`. [failed-changes-nothing] | The `state` before and after (tree hash, nodes, timers, listeners, next timer, clock) is equal except the clock the step itself moved (none) and `errors` (the failed bundle's report is not counted against A: errors must be equal too); the report is on stderr once. |
| 14 | After a failed reload A is alive but broken (its handlers or timers are gone). [a-keeps-working] | The model goes on with taps, commands and waits after a failed reload, and the same T3 checks of the log (`timer-order` and the rest of input-rules.ts) hold for A's whole log. |
| 15 | A bundle that is valid but is not a Solid app, or one that mounts nothing, is a reload to an empty tree and fails for a reason that is not the engine. [valid-by-construction] | Every bundle is `gen/input-spec.ts`'s app (normalised, valid by construction); only the failure kinds below are made broken, each from a valid bundle by one fixed edit (an appended `}{`, an appended `throw`, a cut, an appended `for(;;){}`). |
| 16 | A failure kind that is a valid program (a cut at a statement boundary, an appended throw that the bundler wrapped) is counted as a failure. [failure-is-failure] | The model asserts the reply's `status` is `kept` for these four kinds and, for the cut, picks one the parser refuses; a `reloaded` answer to one of them is a failure of the rule. |
| 17 | A looping bundle runs for 5 s (the default watchdog) and the trial is slow, or hangs. [watchdog-time] | `SCX_WATCHDOG_MS=300` for the V8 hosts; the host's step limit (30 s) turns a hang into a failure naming the step; the loop is drawn rarely. |
| 18 | A trial leaves a `scx-app` running (the twin of each reload doubles the children). [no-strays-reload] | The host closes the reloaded child and every twin at the end and on an exception; `run.ts` counts `scx-app` processes before and after the model step (T3 row 20). |
| 19 | The twin is made from a different bundle than B (the file was rewritten after). [twin-is-b] | The twin is opened from the exact bytes written for B (the model keeps them), never read from the reloaded process's file. |
| 20 | Chained reloads compare with the wrong twin (the twin of the first reload is used after the second). [twin-follows] | After each successful reload the old twin is closed and a new one opened for the new bundle; `reload:chain` proves it ran. |
| 21 | A plant does not reach the child (the C++ plants are compiled into the debug and asan builds; the TypeScript ones are patched in the model process). [plant-reaches-t4] | `SCX_PLANT_BUG` is passed to every child; `scx-app` refuses a name it does not know (engine/scx README row 33); the plant run requires the assertion `reload-leaves-nothing`, the plant's part in the message, a replaying token, and a pass without the plant. |
| 22 | The plants are caught by luck once, not in the commit's run count. [plants-t4] | Every T4 plant is run with the commit's 50 runs and seed 1 and must fail; `reload-keeps-paint-document` is run 20 times in a row and all 20 must fail with `paint-detached` (the results show the 20). |
| 23 | A shrunk failure is not readable. [shrinks-readable] | The plant run prints the shrunk apps (A and B as `app.tsx`), the actions and the script steps; each plant shrinks to at most 2 nodes in each app and 4 actions. |
| 24 | The model leaves the 240 s limit per tear step of a CI job. [budget-t4] | The model runs 50 runs per commit (and 2,000 nightly); `run.ts` prints its time; the macOS `rules` part is already near the limit, so the model runs in its own part (`models`) of the `tear` job. |
| 25 | The fresh twin and the reloaded process both have the bug (a bug shared by both is never seen). [each-side-alone] | The parts `paint-detached`, `no-old-callbacks`, `failed-keeps-a` and the error count read the reloaded process alone; only `tree-equals-fresh`, `counts-equal-fresh` and `events-equal-fresh` compare. |
| 26 | A real product bug is found and only noted. [found-is-pinned] | It is fixed at its cause and pinned in `tools/tear/pins/` (the printed pair and the token); a fix that would change a decision or a documented behaviour stops the milestone and is reported. |
| 27 | The extra console errors of A are counted against B: a handler error that `events.ts` wrote to the console stays in the session's list, while B's log and the host's error count start empty, so `throw-once` blames a reload that did nothing wrong (nightly seed 20261227, two throws in one dispatch and then a reload). [errors-of-the-running-app] | A reload that worked drops the console lines read before it (the marker call before the reload check ends them, on the same pipe). A line A writes during or after the reload still counts. `pins/old-app-error-after-reload.ts` holds the shrunk case. |

### Planted bugs of T4 (before the code)

| Part | Plant | Where |
| --- | --- | --- |
| `paint-detached` | `reload-keeps-paint-document`: `FrameRenderer::set_document` does not detach `RetainedPaint` (the real M6 bug: it kept writing paint marks into the freed document) | C++ (`engine/scx/src/frame_renderer.cc`) |
| `no-old-callbacks` | `reload-keeps-old-timers`: the old runtime and session are not destroyed and their timers run with the new app's | C++ (`engine/scx/src/js_app.cc`) |
| `counts-equal-fresh` | `reload-counts-old-timers`: the number of A's pending timers is added to the new app's count | C++ (`js_app.cc`) |
| `failed-keeps-a` | `failed-reload-drops-tree`: a reload that failed still swaps in the empty document | C++ (`engine/scx/src/dev_reload.cc`) |
| `events-equal-fresh` | `reload-keeps-router`: the pointer router is not reset, so a press held in A reaches B | C++ (`engine/scx/src/js_driver.cc`) |
| `tree-equals-fresh` | `reload-runs-old-bundle`: a reload runs the last good bundle's text, not the file's | C++ (`js_app.cc`) |

The list is the plan; the results section says which plant each part really uses if one had to change.
## T5: deletion proofs, pins, nightly

Decided since: no old test is deleted (D-65), moved pixels have a cap (D-64), and the timing rows count (D-65); the last section of this file has that work.

Written before the code (D-18). This part of T5 deletes nothing: it proves which rows the generated rules cover, so the owner can accept a list of deletions (D-63 Q4). Rows 1 to 4 are the design's table (plans/tear-adoption-design.md, section 8, T5); rows 5 to 22 are what else can fail. The name in brackets is the title of the case, assertion, workflow step or file section that proves the row.

| # | How the setup can go wrong | Check |
| --- | --- | --- |
| 1 | A row is deleted and nothing covers it. [rule-names-checked] | `tools/e2e/failure-list.test.ts` accepts `rule:<name>` in place of a case name for a failure-list row and fails when no tear test asserts that name (a `propTest` title or a model assertion name); a case with a wrong name proves it fails. No existing row is switched to it in this part. `plans/tear-replaced-tests.md` has one line per row. |
| 2 | A found failure is fixed and never pinned. [pins-run-every-commit] | CI runs `tools/tear/pins` on every commit, as part of the `rules` job (pins are `.example`s of their rule) and in the WebAssembly job; a pin with an unknown rule or a stale spec fails. This file says how a failure becomes a pin (section "Pinning a failure"). |
| 3 | The nightly run fails unseen. [nightly-visible] | `.github/workflows/tear-nightly.yml` runs on a schedule and on manual dispatch, on `windows-latest` and `ubuntu-latest`, fails the job on any tear failure, and uploads `.tear-failures`, `artifacts/tear` (tokens, printed apps) on failure. The Mac nightly is a local command, documented here. |
| 4 | A red commit is luck, not the diff. [seeds] | Per commit: seed 1 and fixed counts (unchanged). Nightly: the dated seed, printed at the start of the log and in the uploaded files. |
| 5 | A rule that reads a different symptom is called a replacement. [both-fail] | A row is `can go` only when the old test fails on the plant and the named tear rule fails on the same plant; one without the other is `keep`. |
| 6 | The plant is not a bug of the row's kind (an unrelated plant that happens to break both). [plant-is-row-kind] | Each proof names the plant and says why it is that row's fault class; a plant reused from an earlier milestone is reused only when it truly is; the old test's failure message is quoted and must be about the row's own symptom. |
| 7 | The row no longer exists or means something else (the design predates T1 to T4). [row-is-current] | Each row is read in the test file at this commit, with its line; a missing or changed row is reported as such. |
| 8 | The tear rule runs on fewer backends than the old row (native V8, JavaScriptCore, WebAssembly, the C++ API, a real window). [backends-compared] | The table says on which backends the old row and the rule run; fewer backends is `keep`, with what would be lost. |
| 9 | The rule never generates the row's situation (a buffer of 64 words, a lone surrogate, a handler that destroys itself). [situation-generated] | The proof shows the plant's failure was reached by the generator, not by an example; if the generator cannot reach the situation, the row is `keep` or the generator is strengthened (small) and the change is listed. |
| 10 | The rule catches the plant once by luck, not in the per-commit run count. [per-commit-count] | The tear result is the per-commit run (seed 1, the commit's case or run count), with its replay token, replayed once; a rule that needs more than the per-commit count is `unclear` or `keep`. |
| 11 | The old test is run on a build without the plant. [old-test-planted] | The old test runs with the same `SCX_PLANT_BUG` and a debug build that has `SCX_PLANTED_BUGS` (C++), or the same preload (TypeScript); its failing case names are recorded, and a run without the plant passes. |
| 12 | A new plant lands in a release build, or adds state to a production type. [plants-debug-only] | C++ plants use `SCX_PLANTED_BUGS` (debug and asan presets only; `tools/lint/build-flags.test.ts`); a plant keeps no copy, flag or field in a production type in a build without the option (the T4 review found a bundle copy kept in every build); `wasm-release` and `web:build` are built after the change. |
| 13 | A plant is a lint suppression, a weaker assertion or a looser budget in disguise. [no-weakening] | No existing test, assertion or budget is edited; `git diff origin/master -- tools/e2e` shows only `failure-list.test.ts`. |
| 14 | A rule is blind to something and nobody says. [blind-listed] | Each proof that shows a rule missing a plant lists it in `plans/tear-replaced-tests.md`; a small fix to a generator or rule is made with its own plant and listed. |
| 15 | The nightly workflow never ran, because scheduled workflows only run from the default branch. [nightly-ran] | A temporary `push` trigger on `ci/tear-t5` runs it once; the run id, duration and result are reported; the trigger is removed before the final commit. |
| 16 | A nightly job comes near GitHub's 6 hour limit, or one failure hides the other OS. [nightly-limits] | `fail-fast: false`; `timeout-minutes` set on every job; jobs are split by part (rules, models, plants) when a measured run is above 2 hours. |
| 17 | The nightly workflow uses an action by tag, or a setup that differs from ci.yml. [nightly-pinned] | Every action is pinned by SHA (the same SHAs as `ci.yml`) and the setup is `.github/actions/setup-native` (the ubuntu job installs what `ci.yml`'s wasm job installs). |
| 18 | The Mac nightly is forgotten because CI does not run it. [mac-local] | This file documents the command (`bun run test:tear:nightly` on the Mac, with a native debug, JavaScriptCore and wasm-release build) and where its output goes. |
| 19 | A tear job's steps go over the 240 s budget. [tear-step-budget] | Nothing is added to a per-commit tear step; the CI times of each job's tear steps are reported; Windows `rules` (231 s) and macOS `rules` (about 235 s) get no new step. |
| 20 | The three timing rows fail on slow hosted macOS runners and the answer is a looser budget. [timing-options] | Budgets of `[idle-no-js]`, `[no-dev-no-cost]` and `[timer-wakes-loop]` are not changed; `plans/tear-replaced-tests.md` lists options (count JS entries or wakes, not CPU percent) with a recommendation, and the parent decides. |
| 21 | The AGENTS.md wording names scripts or rules that do not exist. [agents-wording] | Each script and path in the paragraph is one that `package.json` and this folder have, checked by reading them. |
| 22 | Failure files or artifacts are committed. [no-artifacts-staged] | `git status` and `git diff --cached --name-only` are read before each commit; `artifacts/` and `.tear-failures/` are in `.gitignore`. |

## Layout

| Path | What it holds |
| --- | --- |
| `gen/` | The generators. `tables.ts` gathers the tables they read (`schema/generated`, `@scx/tokens`); `values.ts` makes valid and invalid values for a prop from its row; `shorthands.ts` makes arguments for a shorthand from its row; `writes.ts` makes the writes a rule uses and names every label a run must show (`coverageLabels`). `coverage.test.ts` is the check of the generators. |
| `hosts/scene.ts` | One engine and one element in this process: the WebAssembly module as `tools/web/node-run.ts` loads it (needs `bun run web:build`) with the real `@scx/solid` writer in front. |
| `props/*.prop.test.ts` | Property tests, under `bun test` with `@anomaly/tear/pbt/bun`. A test's title is its rule's name. |
| `models/`, `pins/` | Model tests (`*.tear.ts`, from T3) and pinned failures (`pins/destroyed-child-keeps-size.ts`, an `.example` of `edits-equal-fresh`). |
| `plants/` | Planted bugs for the TypeScript side: a source patch applied by `plants/preload.ts` when `SCX_PLANT_BUG=<name>` names it. The shipped code has no hook. |
| `run.ts` | The one entry for the scripts below. It fails on every exit code but 0. |

## Scripts

| Script | What it runs |
| --- | --- |
| `bun run test:tear` | `bunx --bun tear --version` (must be 0.4.0) and `bun test tools/tear/gen` |
| `bun run test:tear:models` | `tear test` over `models/`, 50 runs, seed 1, side by side; the reload model is left out of a machine with no native build |
| `bun run test:props` | `bun test tools/tear/props`: every rule, 100 cases each, seed 1 |
| `bun run test:props:pictures`, `test:props:trees`, `test:props:instances`, `test:props:text` | The same in four parts, for CI: the files that read pictures (`pixels`, `metamorphic`, `reference`), every other file, `tree` (`instances-match-tree`), and `text-layout` (the rules over generated texts) |
| `bun run test:tear:plant:props`, `:ref`, `:instances`, `:models`, `:reload` | The plants that run on every commit, one script a CI step: the other property tests', those of `picture-equals-reference`, of `instances-match-tree`, of the models but the reload one, and of the reload model |
| `bun run test:tear:plant:text` | The plants of the rules over generated texts |
| `bun run test:tear:plant` | Each plant: the rule fails with its own name and a token, the token fails the same way, and passes without the plant. A test with no plant fails the script. Output goes to `artifacts/tear/t0/`. |
| `bun run test:tear:nightly` | The rules with `PBT_PROFILE=nightly` (1,000 cases) and the date as the seed, and the other nightly stages (below) |

To see a failure without `run.ts`: `PBT_REPLAY=<token> bun test -t '<rule>` (with `SCX_PLANT_BUG=<name>` and `--preload ./tools/tear/plants/preload.ts` for a plant).

## Adding to the generators

A new prop, shorthand or token is covered by adding it to `schema/*.json` and running `bun run schema`: the generators read the generated tables and the coverage requirement names the new label. A new rule gets a plant in `plants/plants.ts` before it is committed.

## Pinning a failure

A failure a generated test finds is fixed at its cause, and the fixing commit adds its pin; a failure that is only noted is a failure that comes back. The steps:

1. Take the shrunk counterexample from the failing run: the printed `app.tsx` and `script.json` (`artifacts/tear/.../printed`, or the `spec-json:` line of a property failure) and its replay token (`PBT_REPLAY=tpbt2_...` for a property, `tpbt1_...` for a model).
2. A property failure: put the shrunk spec in `tools/tear/pins/<what-it-was>.ts` as an exported constant (the shape of `pins/destroyed-child-keeps-size.ts`: a comment saying what broke and where it was fixed), import it in the rule's file and pass it as an example (`over(..., [PIN])` in `props/support.ts`, which calls `.example([pin])`), as `props/edits.prop.test.ts` does. A call-site value that failed goes in as an inline `.example(...)` of `call-site.prop.test.ts`.
3. A model failure: keep the token in the commit message and the printed pair in the pin file's comment; replay it once with `bunx --bun tear test <model> --test <id> --replay <token>` before the fix (it must fail) and after it (it must pass).
4. Fix the cause, then run the rule: it must pass with the pin in, and fail with the fix reverted.

A model takes no examples, so a reload failure that needs to run on every commit goes in `props/reload-pins.prop.test.ts`: the pin file holds the shrunk pair, and the test runs its actions on the reload rig and checks them with the model's own rules.

Pins run on every commit: `test:props` runs every `props/*.prop.test.ts`, which import the pins, in the `rules` and `pictures` parts of the CI `tear` job (`native.yml`: Windows on every commit, macOS on a schedule) and in the ubuntu `wasm` job. `gen/pins.test.ts` fails when a pin file is not imported by any rule, so a pin cannot sit unused.

## R4: the picture against the CPU reference (D-64)

The other picture rules compare the engine with itself, so a fault in a shader, the blend state or the read-back is the same on both sides. `picture-equals-reference` (`props/reference.prop.test.ts`) compares the GPU with the CPU reference (`tools/ref`, see "The tear rule" there for the results, the shares and the failure list). Its apps come from the edit and paint generators and from `gen/look-gen.ts`, which draws borders, gradients, blurred shadows, rounded clips and mirrored text; the single-prop apps of the general generator almost never draw them. A run has 40 cases per commit and 1,000 at night.

`instances-match-tree` (`props/tree.prop.test.ts`) checks what that rule takes as given: the numbers paint puts into each instance, against a model computed from the tree dump (`tools/ref`, "The instances against the tree", which also lists its four plants). It needs a GPU adapter for the scene file.

The rule and its plants have steps of their own, outside the `rules` and `plants` job parts, which had no room for them under 240 s. The CI `tear` steps of `native.yml`:

| Job part | Steps |
| --- | --- |
| `rules` | `test:tear`, `test:props:trees` |
| `pictures` | `test:props:pictures` |
| `models` | `test:tear:models`, `test:props:instances` |
| `plants` | `test:tear:plant:props` |
| `ref-plants` | `test:tear:plant:ref` (on hosted macOS only a report up to `REF_REPORT_LAST_DAY`), `test:tear:plant:instances` (gates everywhere) |
| `model-plants` | `test:tear:plant:models` |
| `reload-plants` | `test:tear:plant:reload` |
| `text` | `test:props:text` |
| `text-plants` | `test:tear:plant:text` |

The ubuntu `wasm` job runs `test:tear:plant` and `test:props`, which take every file and plant and skip what needs a native build.

Ten plants change how the GPU draws (`engine/gpu/src/shaders.cc` swaps one text in the shader, and stops with status 2 unless it is there exactly once). Four run on every commit, six at night. The plant run keeps no compiled shader, and replays the failure from the kept files too.

On this PC (D3D11, 6 cores) the four per-commit plants took 11 to 21 s each and all ten 98 s (WARP: 59 s).

Tear steps on hosted Windows (CI run 53059989139): `rules` 201 s (generator 7 s, property tests 194 s), `pictures` 108 s (the reference file 42 s of it, 43 pictures at 860 ms to draw and 53 ms in the reference), `plants` 140 s, `ref-plants` 35 s (12 to 27 s a plant), `model-plants` 155 s, `reload-plants` 60 s, `models` 47 s. All are under 240 s. The ubuntu `wasm` job skips the rule and its plants, and says so.

Hosted macOS only reports this rule and its plants, as a warning, up to the day `REF_REPORT_LAST_DAY` in `native.yml`, then gates. `run.ts` refuses the variable on another system.

## The nightly run

`.github/workflows/tear-nightly.yml` runs `bun run test:tear:nightly` every night (03:23 UTC) and by hand (`workflow_dispatch`), on `windows-latest` (native debug build and WebAssembly) and `ubuntu-latest` (WebAssembly only; the native rules and plants are reported as skipped). It runs every rule at 1,000 cases and every model at 2,000 runs with the date (YYYYMMDD, UTC) as the seed, the printed apps, every plant including the nightly-only ones, and Scx-launch's rules (`apps/scx-launch`) at 1,000 cases. It runs five stages (rules, models, printed apps, plants, launch), each in its own process, so a failure in one does not hide the others; the run fails at the end naming each stage that failed (Windows takes about 90 minutes, Ubuntu about 14). A failure fails the job, prints the replay token and the shrunk app in the log, and uploads `.tear-failures` and `artifacts/tear` as `tear-nightly-<OS>`. A nightly failure becomes a pin by the steps above, with the seed of its date.

The Mac nightly is a local run, because hosted macOS runners were unavailable more than once (D-61 M3, M4). On the Mac, with the native debug build, the JavaScriptCore build and the WebAssembly module built (`bun run configure && bun run build`, `bun run configure mac-debug-jsc && bun run build mac-debug-jsc`, `bun run configure wasm-release && bun run build wasm-release && bun run web:build`):

```
bun run test:tear:nightly
```

It prints the dated seed and every replay token; `artifacts/tear/` and `.tear-failures/` hold the files. Run it when a change touches the engine, the reload path or JavaScriptCore, and at least weekly.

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

### T2 numbers (CI run 50710675845, commit a680675, all jobs green)

| | Windows | macOS | ubuntu (no native build) |
|---|---|---|---|
| tear steps summed (gen tests, plants, rules, cost) | 360 s | 333 s | skips the native rules and plants |
| rules step `bun test tools/tear/props` | 198.6 s | 203.3 s | |
| `stale-paint-mark` plant (the slowest) | 71.5 s | 46.1 s | skipped |
| one snapshot (320x200, with the damage check) | 205 ms | 123 ms | |
| pixel cases per commit | 21 cases, 109 snapshots, 15 not blank, 12 with a kept incremental frame | same | |

The T1 totals were Windows 147 s, macOS 177 s. T2 takes the tear total to 360 s and 333 s, **over the 240 s budget**. The pixel rules are not the main cost (about 36 s on macOS, 45 s on Windows for the 21 cases); the T1 rules `valid-never-fails` and `replays-exactly` are about 120 s of it, and the 13 plants about 150 s. Proposal, for the user to decide: run the two slow T1 rules and the `stale-paint-mark` plant in the nightly profile, which brings both OSes under 240 s without touching the T2 rules. The pixel case count stays at 20.

### T2 metamorphic rules: results (CI run 50719685253, commit b2943e0, all jobs green)

- Rules: translate-invariant, wrap-invariant, invisible-changes-nothing and disjoint-order-free pass on the honest engine, byte for byte (max channel delta 0, 0 pixels differ) on Windows and macOS CI and locally; 48 of 48 cases drew something. No engine support was missing: a whole-pixel translate and a position offset both give exact pixels, with the fractional text heights the layout makes.
- Plants, each seen failing, shrunk to at most 3 nodes, printed, and replayed with the same failure: `translate-half-pixel` (a translate in y lands half a pixel off: max channel delta 95, 24 pixels differ), `wrapper-shifts-child` (190, 40 pixels), `zero-opacity-paints` (237, 8000 pixels), `later-siblings-fade` (19, 960 pixels).
- Deviation: the scenes are built from generated numbers (a clipped box with an optional nested box and Text, an optional static box, a stage, 3 to 8 cells), not drawn from the T1 app generator, because the rules need to know the footprints. The wrap rule wraps an absolute box, so the wrapper cannot change layout; the rule does not wrap flow nodes. The "pixels outside both footprints" check is made in translate-invariant (the footprint is the box's rectangle before and after).
- Time: the rules step is 213.4 s on Windows and 215.4 s on macOS (199 s and 203 s before); the four plants cost 28 s. The tear steps sum to 394 s (Windows) and 385 s (macOS), over the 240 s budget, as before; the proposal above (the two slow T1 rules and `stale-paint-mark` to the nightly profile) takes about 250 s off, and the metamorphic rules stay in the commit's run.

## T3 results (Windows, macOS and CI)

- **Rows 1 to 24**: all hold. Rules pass on the honest engine for 50 runs, seed 1, on WebAssembly and native V8 (local and Windows CI); the timers model has 1,400 steps and the input model 1,200 per run; every coverage label is met (tie 92%, zero-delay 86%, interval 96%, clear-live 88%, clear-unknown 100%, set-in-callback 90%, clear-in-callback 94%, tap:on-node 68%, off-node 98%, edge 100%, burst 90%, press-ends-elsewhere 56%, on-removed 32%, every handler 8 to 20%). On the Mac (M3 Pro, at 9820234, with V8 and JavaScriptCore builds present) both models passed 50 of 50 runs and all 14 plants were caught and replayed.
- **Plants** (14 new, all caught by the named assertion, shrunk to at most 2 steps, printed as a type-checking app plus `script.json`, replayed with the `tpbt1_` token, and the token passes without the plant): C++ `timer-tie-reversed`, `timer-early`, `clear-interval-ignored`, `overdue-at-now`, `now-off-by-one`, `idle-enters-js`; TypeScript `wasm-no-nesting-clamp` (backends-agree; replaces `wasm-clock-tie`, which the clock's own code cannot express), `press-to-parent`, `removed-handler-runs`, `throw-reported-twice`, `insert-under-n0-lost` (tree-matches-log), `host-loses-lines`, `host-drops-command`, `host-hides-timers`. Shrunk examples: press-to-parent = two nested Pressables and one tap ("the boxes say the presses are [n2] and the app ran []"); removed-handler-runs = one Pressable with removeSelf and a tap burst of 2; throw-reported-twice = one throwing Pressable and one tap ("1 call(s) threw and the host reported 2"). None is nightly-only: the slowest is 55 s on Windows.
- **Deviations**: (1) commands reach the app as `scxDo.<name>` call steps through a Proxy (`set_<label>_<delay>_<t|i>_<then>`, `clear_<n>`, `remove_<key>`, `now`); (2) all checks run in `check` at the boundary, the `reply` hook is unused; (3) the native app's console goes to stderr, not stdout, so the host reads the log there; (4) a timer armed in a callback, or an interval after 5 fires, is clamped to 4 ms by both clocks, and `nothing-overdue` allows it; (5) the throw rule was asymmetric when T3 was first written (WebAssembly kept only the first dispatch error and was asked for at least one and at most one report per throw, native for exactly one); it is now the same assertion on both (see the dispatch-error fix); (6) at T3 a tap on nothing was not an idle step, because it entered JS twice. This was a bug, since fixed: the router makes no record for it, but a scripted or headless run pumped JS after all input (engine/scx README rows 79 and 80). A tap that makes no press record is now an idle step of `idle-no-js`; a lone `down` or `up` step is not counted as one. Replay token of the failure before the fix (`models/input.tear.ts`, test `input`): `tpbt1_VFBCVAEBsxiADk5zZUMCAAABAAkAAQAABwAAAwAABwAABgAAAgAACAAABwAAAgAHAAAJAQAJAgAIAwIBAwUBAwYBAwcBAAAABgADAEAAAAkAAAIAAwAAAwMBAQMCAQC-E6W1`.
- **Dispatch-error fix (owner's decision, 2026-12-21)**: `WasmEngine` kept only the first dispatch error (`firstDispatchError ??=`), and the script player compared that one string before and after a step, so every later throwing handler was invisible on WebAssembly. Native was right per D-61 M3 (one report per throw: the dispatch reports its first failure and `events.ts` writes the others to the console as errors). `WasmEngine` now counts every dispatch error (`dispatchErrorCount()`; `dispatchError()` is still the first, and `dispatchErrorSinceMark()` is the first since the last mark, so the script player reports a step's new throw without storing the messages), the script player reports the first new throw instead of comparing a string, and the tear WebAssembly session counts `errors` as failed calls + dispatch errors + timer throws, like native's `state.errors`. `throw-once` is now one assertion on every backend: reports (host errors plus the handler-throw console errors) equal the throws in the log. The plant `throw-reported-twice` is still caught by it. A tap that hits nothing entered JS twice at the time. The cause was `JsDriver::settle()` calling `pump()` (the frame hook and the microtask drain) when nothing wanted a frame; it now pumps only when `frame_wanted()`, as a window frame does.
- **Times, Windows CI**: model input 19.9 s, timers 28.2 s; `tear` step 33.3 s; plants 158.6 s (30 plants; the 14 new ones about 215 s of process time, 8 to 55 s each); rules 164.6 s; cost 8.7 s. Steps run partly side by side; in one job they took about 365 s, so tear moved to its own CI jobs (D-63, 2026-12-21), each under 240 s. The two models cost 48 s. `stale-paint-mark` is the only nightly plant. Nightly runs the models at 2,000 runs with a dated seed.
- **Local checks**: lint 0 errors (JS, anti-slop, clang-format, clang-tidy, wasm tidy), typecheck, lint-rules, tear, tear:plant, props, e2e (546 s), asan (271 s) all pass; `drive.test.ts [drive-js-entries]` and `[drive-js-entries-cpp]` added.

## T4 results (Windows local; CI run 51230889965 on 5218842 and the run after the fix)

Measured on Windows 11 (V8 only; JavaScriptCore runs on the Mac and is not measured here). Only what was run is listed.

- **Headless `--dev` did not reload before T4.** Run on the baseline binary: with `--drive --dev`, after a bundle write, 600 ms and a `wait`, the tree still showed the old app. Only `windowed_run.cc` built a `DevWatch`; `headless_run.cc` never did, so `--dev` there started the watchdog and nothing else. Now `--drive --dev` has a `DevWatch`, and a write alone still changes nothing: only the `reload-check` step reloads. The window and the step call one function, `dev_poll` (`engine/scx/src/dev_reload.cc`); `drive-reload.test.ts [reload-check-shared]` requires one definition and one call from each.
- **Model:** `models/reload.tear.ts`, 50 runs, seed 1: 50/50 passed, 700 steps, 35 s on one V8 host. Per-commit models step (`test:tear:models`: input, timers, reload side by side) 36 s; nightly is 2,000 runs with the dated seed. `test:tear` (version check and generator tests) is now 3 s, and `rules` keeps `test:props` (71 s).
- **Coverage shares (50 runs):** `reload:ok` 88%, `reload:failed` 46%, `reload:input-then-reload` 58%, `reload:timer-live` 60%, `reload:held-across` 34%, `reload:half-written` 24%, `reload:host-saw-partial` 24% (the child's `bundleBytes` equals the bytes of the cut file written directly), `reload:syntax-error` 16%, `reload:top-level-throw` 18%. The run fails when one is under its minimum (20, 20, 10, 10, 2, 3, 3, 3, 3). A looping bundle is offered too (V8 with `SCX_WATCHDOG_MS=300`); JavaScriptCore reports it as `skipped` (D-44, no watchdog), as `dev.test.ts` row 22.
- **Plants (`test:tear:plant`, 88 to 97 s for all 41 plants, the six new ones 8 to 35 s each):** each fails `reload-leaves-nothing` with its own part tag (the run requires the tag), shrinks to a printed app A and a printed app B (both type-check), replays by token and passes without the plant.

| Plant | Part | Shrunk to |
| --- | --- | --- |
| `reload-keeps-paint-document` (the M6 bug: the frame renderer keeps the old document) | `paint-detached` | A 2 nodes, B 2 nodes; snap, reload |
| `reload-keeps-old-timers` | `no-old-callbacks` | 2 and 2 nodes; set a timer, reload |
| `reload-counts-old-timers` | `counts-equal-fresh` | 2 and 2 nodes; set a timer, reload |
| `failed-reload-drops-tree` | `failed-keeps-a` | 2 and 2 nodes; a syntax-error reload |
| `reload-keeps-router` | `events-equal-fresh` | 2 and 2 nodes; down, reload, up |
| `reload-runs-old-bundle` | `tree-equals-fresh` | 2 and 3 nodes; reload |

- **M6 plant, 20 runs in a row** (`SCX_PLANT_BUG=reload-keeps-paint-document tear test models/reload.tear.ts --runs 50 --seed 1`, run 20 times): 20 of 20 failed with `reload-leaves-nothing [paint-detached] ... (paint: stale)`. The real bug only crashed one run in four. It is caught every time because the `reload-check` reply now reports `paint` (`none`, `current`, `detached`, `stale`): a pointer compare, not a crash that depends on freed memory. The cost is that the rule needs a snapshot before the reload (the generator draws one in about half of the runs that reload).
- **No product bug found.** The plants are in `SCX_PLANTED_BUGS` builds only; `planted::active` is `constexpr false` in the WebAssembly build, which compiles.
- **Open:** one `test:tear:plant` run on this machine stayed on the `reload-keeps-router` plant for over eight minutes; I stopped it. The plant alone (34 s) and the whole step again (89 s) pass, and I did not find the cause. A missing bundle file is `unchanged`, not `retry`, as in the window (the failure list's row 68 says so). `retry` (a file that has a stamp but cannot be read) is not forced by any case. Pixel equality of the first frame after a reload is checked against a fresh process only in `drive-reload.test.ts` and by the model after a snapshot.

- **Review (2026-12-23, Windows):** three fixes in 977870b: the bundle text is kept only under `reload-runs-old-bundle` (every build kept a copy before), a failed reload must be reported `kept` (`unchanged` or `retry` would mean the bundle was never tried), and a misplaced comment. With them: lint 0, `test:asan` 0, e2e 731 pass, 0 fail, and `test:tear:plant:reload` 10 of 10 runs in 42 to 43 s, so the eight-minute run above did not come back; its cause is still unknown. One e2e run before that stalled for 240 s in `wasm.test.ts [memory-growth]` and the 53 browser cases after it failed with it; five runs of that file and a full e2e run then passed. The cause of the stall is unknown. What let it last 240 s is fixed: the 60 s limit of `Cdp.ready()` (`tools/web/browser.ts`) was only looked at between calls, so one lost reply waited for ever.
- **First CI run (5218842), what it showed:** all jobs green except `tear models (macOS)`. The reload model failed there on JavaScriptCore: for a `loop` reload the rig skipped the whole reload (no watchdog, D-44) and so did not run the command it runs after every other failed reload, so the JavaScriptCore log was one line short of the V8 one and `command-ran` failed (shrunk to 3 steps: mount, a loop reload, a `set`). Fixed in the rig: the skip runs that command too. Not run on this machine (V8 only), so only CI shows it.
- **Step times in that run:** Windows `models` 89 s, `rules` (generator 6 s, props 230 s), `plants` 179 s (all 41 plants); macOS `rules` (generator 6 s, props 152 s), `plants` **326 s, over the 4-minute budget**: the six reload plants run on both engines and took about 120 s of it. The ubuntu wasm job's tear steps: generator 4 s, models 12 s (no native build, so the reload model is left out), plants 31 s, props 48 s. So the reload plants moved to their own job part, `reload-plants` (`test:tear:plant:reload`; `plants` runs `test:tear:plant:core`); the numbers of that layout follow.
- **Second CI run (10cfccb, run 51340707208, rerun once):** green: `check` (Windows), `asan` (Windows), `wasm` (ubuntu), `tear rules`, `models`, `plants` and `reload-plants` on Windows, `tear models` and `tear reload-plants` on macOS (the JavaScriptCore fix works). **Not run:** macOS `check`, `asan`, `tear rules` and `tear plants` were cancelled twice with "not acquired by Runner of type hosted" (runner capacity, after the one rerun the brief allows); they have no result for 10cfccb. On the first run (5218842) macOS `check`, `asan`, `rules` and the six reload plants passed, and the C++ did not change between the two commits.
- **Step times, second run:** Windows `models` 82 s, `rules` 7 s + 224 s (props), `plants` (core) 160 s, `reload-plants` 85 s; macOS `models` 67 s, `reload-plants` 138 s (V8 and JavaScriptCore); ubuntu wasm job: generator 3 s, models 11 s, plants 25 s, props 41 s. The macOS `plants` (core) step has no time for this layout; it was 326 s with all 41 plants in one step (the six reload ones took about 120 s of that), so I expect it near its earlier 206 s, which is not measured. Windows `rules` is the closest to the 240 s budget (231 s with the generator step; props alone took 151 to 174 s in earlier runs).

## T5 part 2: replay, moved pixels, timing rows, scheduled macOS, the browser stall

Each list was written before the code it is about (D-18).

### Replay (the same seed gives the same token)

| # | How it can go wrong | Check |
| --- | --- | --- |
| R1 | A run of tear starts from the counterexample an earlier run saved in `.tear-failures/`, shrinks it further and prints another token. [fresh-store] | A token is only compared between runs with `PBT_FAILURE_DIR=none`. |
| R2 | Two WebAssembly runs are alive at once and share `globalThis.__scx_host`, `scxLaunch` and `scxNextEdit`, so one app writes or edits through the other's globals and a case passes or fails by timing. [one-wasm-run] | `runOnWasm` queues its callers, so one run owns the globals at a time. |
| R3 | One side of an observation throws and the failure is reported while the other sides still run; the next shrink case starts beside them. [all-sides-settle] | `observe` and `observeEdits` wait for every side to end, then throw the first error in side order (not the first in time). |
| R4 | The fix is believed without a proof. [same-token] | `bun tools/tear/replaced/run.ts writer-id-reuse`'s plant, seed 1: five runs in a row print the same token, and the token fails the same way five times in five new processes. |

### Moved pixels (D-64: 2 levels per channel, zero pixels over)

| # | How it can go wrong | Check |
| --- | --- | --- |
| P1 | The cap leaks into the rules that must stay byte-exact. [cap-only-moved] | Only `compareMoved` takes a cap, `MOVED_CAP` = 2; `compare` and `compareOutside` have none, so `invisible-changes-nothing`, `disjoint-order-free`, `wrap-invariant` and the pixels outside both footprints stay exact. |
| P2 | The cap is an average or a share of pixels. [zero-over] | A single pixel with one channel over the cap fails the rule. |
| P3 | A failure does not say how bad it is. [delta-said] | The message has the worst channel difference, its position and the number of pixels over the cap. |
| P4 | The cap hides the planted half-pixel move. [half-pixel-still-fails] | `translate-half-pixel` still fails `translate-invariant`, shrinks and replays in `test:tear:plant`. |
| P5 | Pixels are read back for nothing. [readback] | A moved picture never has the hash of the picture before it, so the rule reads both as raw bytes, as before; no new snapshot or file is added. |

### Timing rows (D-65: counts everywhere, time only outside CI)

The rows are `[idle-no-js]` and `[timer-wakes-loop]` (`tools/e2e/timers.test.ts`) and `[no-dev-no-cost]` (`tools/e2e/dev.test.ts`). The window's exit line, `{"type":"stats"}`, gains `appFrames` (drawn frames after the first that something invalidated, whatever OS event shared them), `wakes` (returns from the OS wait), `timedWakes` (waits that ran to their limit), `deadlines` (turns on which a deadline had passed) and `jsEntries`.

| # | How it can go wrong | Check |
| --- | --- | --- |
| C1 | An idle loop spins or polls and only the CPU limit would see it, which CI no longer checks. [wakes-bounded] | A wait that runs to its limit ends at a deadline, so `timedWakes` is never above `deadlines`, on every machine. |
| C2 | An idle app enters JS or draws. [idle-counts] | The 2 s and the 12 s run have the same `jsEntries` and `deadlines`; `appFrames` does not grow, and `frames` is at most 1 + `resized` + `exposed` + `appFrames` (C8). |
| C3 | A timer wakes the loop more often than it has to, or not at all. [timer-counts] | `[timer-wakes-loop]` holds `deadlines` to 2 or 3, `timedWakes` to at most `deadlines`, and requires both timers to have fired and drawn. |
| C4 | The count rows cannot fail. [count-can-fail] | A temporary 100 ms poll in the window loop, and a temporary extra JS entry, each make the rows fail; the change is removed. |
| C5 | A limit is weakened, or is not checked anywhere. [limits-local] | The CPU and time limits keep their values and are asserted when `CI` is not `true`; in CI the measured values are printed. |
| C6 | The counter costs something in a release build. [counter-cost] | Two clock reads and two increments per OS wait, on a path that has just made a system call; `appFrames` adds one flag per invalidation the loop takes and one test per frame, with no allocation. |
| C7 | The mouse moves over the window, or other programs send it messages, and the counts differ. [noise] | `wakes` is printed and not gated. Seen: 24 wakes with the rest of the suite running, against 5 to 8 alone, which failed a first version of the row (limit 16). |
| C8 | The expose of a window that appeared is queued after the first frame and handled whenever the loop next wakes: at once, together with the app's own frame, or on the exit turn, where it is counted and never drawn (now only when the OS sends it that late; see C10). Comparing total frames then fails with nothing wrong (hosted macOS run 52523981089: 1 frame then 2, 1 expose in both), and counting only the frames with cause `invalidate` misses an app frame that shared its turn with an OS event. [frame-merge] | The exit line counts the drawn frames, after the first, that something invalidated, whatever OS event shared them; the long run has no more of them than the short run, and `frames` is at most 1 + `resized` + `exposed` + that count. |
| C9 | The exit line lacks a member, or has one that is not a whole number (a stale binary, a renamed field): every comparison with `undefined` is false, so the count rows pass and prove nothing. [stats-complete] | `loopStats` throws, naming the member and printing the line. Every test that reads the line uses it (`timers`, `dev`, `damage`). |
| C10 | The loop sleeps on the expose, so it is handled on the exit turn and never drawn (`frames` 1, `exposed` 1, `appFrames` 0 on hosted macOS): the sum in C8 allows that. [expose-drawn] | The 12 s run that counts an expose draws at least 2 frames. |

### The browser harness stall (E), listed before the code

`[memory-growth]` in `tools/e2e/wasm.test.ts` stalled twice inside a full `bun run test:e2e` and passed alone. Ways a page can fail to get ready, each with what the failure report must show:

| # | Way it can fail | What the report shows |
|---|---|---|
| S1 | A file of the page is asked for and never answered, or fails. | Requests with no end, and failed requests with their error. |
| S2 | The page script throws, or logs an error, before it sets `scxReady`. | Page exceptions and console lines. |
| S3 | The navigation never commits, so the wait runs in `about:blank`. | The URL, `readyState`, the navigations seen and the `Page.navigate` reply. |
| S4 | The renderer crashes. | The crash event. |
| S5 | A call gets no reply (the browser or the tab hangs). | The call, how long it has waited, whether the browser process is alive. |
| S6 | The harness drives a browser it did not start, because the port was already taken. Seen: `launch()` on a taken port returned the other browser and said nothing. | Fixed at the cause: the browser picks a free port and the harness reads it from the profile it made. |
| S7 | Browsers left by an earlier file or run take memory, the GPU or the ports. | Every `scx-browser` process on the machine, with its port. |
| S8 | An extension the browser ships with cancels a request of the page. This is what the stall was (below). | The failed request with its error. |

`bun test` runs the files of `tools/e2e` one after another in one process, so no two files run at the same time. Another run on the same machine (another checkout) can.
Proof that the rows can fail (Windows, win-debug, each change removed after). A 100 ms limit on the OS wait in `run_loop.cc`, which never goes through `deadline()`: 15 timed wakes for a limit of 3 in `[timer-wakes-loop]`, 106 for 2 deadlines in `[idle-no-js]`, 107 for 1 in `[no-dev-no-cost]`. An extra 5 s timer in the two idle apps: `JS entries 7 then 11` and `3 then 7`.

The CPU limit of `[idle-no-js]` (under 2% of a core over the extra 10 s) is as it was, and it is noisy on this machine as it was: CPU time of one run read 188 to 438 ms, and one of about 20 runs was over the limit.

### What the stall was (E)

Helium ships uBlock Origin as a component extension. It starts in every fresh profile, holds the network while it loads its lists (`vAPI.net.suspendDepth` 1 or 2, with one restart of its background page, until about 2 s after launch) and cancels requests. A tab opened then could lose `main.js` (`net::ERR_ABORTED`): the page was complete, `scxReady` was never set, and nothing else was pending. `[memory-growth]` is the second test to open a tab in the shared browser, so it was the one that stalled. The 240 s form of the stall was the same wait before `Cdp.ready()` had a working 60 s limit (an inference: that run left no report).

| Seen (Windows, Helium 0.23.4.1) | Stalled |
| --- | --- |
| Before, fresh browser, second tab at once | 3 of 8 browsers |
| Tabs opened 5 s after launch | 0 of 32 tabs |
| `--disable-component-extensions-with-background-pages` | 1 of 160 tabs, uBlock still running: the switch does not remove it |
| `launch()` turns the extension off on `chrome://extensions` | 0 of 160 tabs headed, 0 of 40 headless |

Writing the profile's `Preferences` does not turn it off either. The fix is in `launch()` (`tools/web/browser.ts`): the harness turns every extension off before it returns the browser, and stops the browser and fails when that takes more than 30 s. No test is retried and no limit is longer. The report that found it stays: a page that is not ready, and any call with no reply for 90 s, print the URL and state, the requests with no end, the failed requests, the console and exceptions, and the harness browsers on the machine.

### macOS on a schedule and two property jobs (C), listed before the code

| # | How it can go wrong | Check |
| --- | --- | --- |
| M1 | The schedule tests the same commit again and again. [sha-gate] | A small ubuntu job skips the macOS jobs when the last successful run of `macos.yml` on master was at this SHA. |
| M2 | A commit whose run failed, or never got a runner, is never tried again. [retry-next-tick] | Only a successful run counts, so the next tick runs it. |
| M3 | A person asks for a run and the gate skips it. [dispatch-runs] | `workflow_dispatch` always runs. |
| M4 | The gate cannot read the runs and skips. [gate-fails-open] | No answer counts as "not tested". |
| M5 | The next tick cancels a run that is still going. [no-cancel] | `cancel-in-progress: false`. |
| M6 | The gate can do more than read. [least-permissions] | `actions: read` and `contents: read`, nothing else. |
| M7 | macOS and Windows run different steps as one is edited. [one-step-list] | Both call `native.yml` with the OS as input. |
| M8 | Splitting the property tests drops a rule file. [shards-cover] | One job runs the named picture files, the other every other `.prop.test.ts`, so a new file cannot fall between; `gen/pins.test.ts` asserts both steps are in `native.yml`. |
| M9 | A split shortens a job by running less. [same-cases] | Cases, rules and the 240 s limit are unchanged; a rule moved to its own file is moved whole. |

Measured on [the first run of `macos.yml`](https://github.com/jhomra21/solid-c-plus-plus/actions/runs/51508973283) (from this branch, by a temporary push trigger) and [the `ci` run of the same commit](https://github.com/jhomra21/solid-c-plus-plus/actions/runs/51508973273): every job of both passed. Three macOS jobs were not acquired by a runner the first time (0 steps) and passed on one rerun.

| Tear steps of a job | Windows | macOS |
| --- | --- | --- |
| `rules` (CLI and generator, then the property files with no picture) | 173 s | 152 s |
| `pictures` | 63 s | 47 s |
| `plants` | 110 s | 159 s |
| `reload-plants` | 91 s | 138 s |
| `models` | 54 s | 106 s |

Before the split the Windows `rules` tear steps were 124 to 239 s against the 240 s limit. The gate script, run in bash with each event: a schedule at the tested commit skips; a new commit, a manual dispatch and a failed query run.

## T5 part 3: reaching the bugs tear missed (D-65)

Written before the code (D-18). The old tests stay. Each row is a way the rules can still miss the bug, or prove nothing. Every oracle is the real code: a fresh process, a full repaint, the checking mode or another backend (D-63).

| # | Gap (old proofs) | How it can go wrong | Check |
| --- | --- | --- | --- |
| G1 | `damage-opacity-parent`, `damage-radius-clip`, `damage-bounds` | Edits pick any node and any prop, so a parent's opacity rarely changes over an unchanged child, a clipping node's radius rarely changes, and a culled node rarely comes back. [paint-reached] | Repaint apps (`gen/paint-gen.ts`) put a faded parent, a rounded clip or a culled box in the tree and then edit the one prop that matters. `retained-equals-full` fails when too few cases made each change. |
| G2 | `writer-chunk-flush`, `writer-overflow` | Generated apps never fill the op buffer, so no rule sees a flush or a dropped batch. [buffer-full] | A rule runs apps on WebAssembly with small writer buffers (no change to the shipped sizes). The tree equals the same app with the shipped ones. A share of cases must flush. |
| G2b | found while planning | A batch that fails after a flush is dropped in JavaScript only. The flushed chunks stay pending in the engine and the next commit applies them. [dropped-batch] | A batch that cannot fit is written after others have flushed. It must throw. A later write to a node of that batch must be refused as unknown, and the tree must not change. |
| G2c | found in review | Batches that committed but have not been applied share the buffer with the next one. If that one must flush, the engine refuses the chunk (it holds a COMMIT) and empties the buffer. If it fails, the writer resets the buffer. Either way the earlier batches are lost and nothing says so. [earlier-batch-survives] | A rule commits batches from timers with no frame between, then a batch that fails without a flush, fails after one, or succeeds with one, with and without a read between or inside. The tree equals the same batches run with the shipped buffers, without the failed one. It runs on WebAssembly and on the native host. |
| G2d | found while fixing G2c | The engine keeps a refused chunk (the batch passes the pending chunk limit) until the next apply. A fix that applies before the drop would report that chunk as a refused batch and stop the app, where only that batch should be lost. [refused-chunk-drops-one-batch] | A batch with more ops and text than the limit follows a committed batch and is followed by another. It must throw `chunk_rejected`. The engine reports no refused batch, and the tree equals the same batches without it. On WebAssembly and on the native host. |
| G2e | found by the nightly run of 2026-12-28, two faults of these rules and none of the engine | (1) The later write was `width`, which a `size` written after `width` overrides, so there was nothing to send or refuse. (2) Only the run with the failed batch read (`hitTest`), which lays out. Yoga keeps a size that moved by less than 0.0001, so the extra layout changed a tiny `widthPercent` child. [later-write-sends] [same-reads] | The later write is `minWidth` (`LATER_WRITE`), which no shorthand or prop overrides. Both runs of a comparison read at the same places. Trees are still compared exactly. Pins: `later-write-overridden-by-shorthand.ts`, `read-on-one-side-only.ts`. |
| G2f | found by a nightly run with seed 20270101 | On the native host a flush or a drop with a committed batch waiting also laid out, which nobody asked for and which WebAssembly does not do. The run with small buffers then had one layout more than the other, and Yoga kept a tiny `widthPercent` child at another width. [flush-no-layout] The fix can break a read: it must lay out even while a refused chunk stops it from applying, because the flush before it no longer does. [read-after-refused-chunk] | `dropped-batch-keeps-earlier` compares the trees exactly. Pin: `flush-lays-out.ts`. The two names are cases of `tools/e2e/js-bridge.test.ts`, which count the layouts the bridge asks for. |
| G3 | `writer-cycle`, `writer-anchor`, `writer-dead-node` | No generated edit is one that must be refused. A refused edit that the model also leaves out could be accepted and still compare equal. [refused-edit] | The edits include an insert into its own subtree, an anchor of another parent and a removed node inserted again. The app fails if the call does not throw. Then `edits-equal-fresh` compares after the later edits. |
| G4 | `events-buffer-full` | No burst is larger than the event buffer, and no model reads the dropped count. [events-counted] | The input model has a tap burst past the buffer. Presses the app ran plus events the host says it dropped equal the taps. |
| G5 | `timers-starve` | A wait runs passes until nothing is due, so a bug that runs a timer twice in one frame looks the same. [one-frame] | The timer model has a `frame` action that runs one frame. No timer fires twice in it, and a timer armed in it does not fire in it. |
| G5b | `timers-huge-delay` | No delay is near 2^31 ms and no wait is that long. [huge-delay] | The timer model draws 2^31 - 1 and 2^40 and waits 2^31 - 1 when no interval is live. |
| G6 | `writer-virtual-marker` | A marker is made only for an empty dynamic slot beside other children. No generated app has one. [empty-slot] | A keyed View of the generated app has an empty slot beside its children. `valid-never-fails` sees the refused batch. |
| G6b | `writer-frame-seq` | The engine only asks that frame numbers rise. A jump of two breaks no promise, and a rule that expects steps of one copies the writer. | No new rule. The old row `[frame-seq]` stays the check. |
| G7 | `damage-insert`, `damage-text-node-swap`, `damage-mark-cap` | The plant may change nothing, because another mark covers it. Then neither test can catch it. [plant-is-a-bug] | For each, find the case where the mark is the only one. Make `retained-equals-full` reach it, or move the plant to a mark that matters and run the proof again. |
| G7b | `dev-bundle-missing` | The plant only changes the reply of a reload check (`retry`, not `unchanged`), and no model removes the bundle. [bundle-gone] | The reload model removes the bundle, asks for a check and requires `unchanged` and an unchanged app. |
| G8 | all of the above | A rule reaches the new case at seed 1 by luck. [other-seeds] | Each proof also runs five other seeds with the plant, and the number that caught it is reported. |
| G9 | all of the above | The new cases push a tear step over 240 s, or push old cases under their shares. [budget] | Step times are measured again. No case count or share is lowered. |

Since D-67 Yoga's cache compares sizes exactly (`third_party/patches/yoga-exact-cache.patch`), so the tolerance of G2e and G2f is gone: an extra layout no longer changes a tree. Both pins stay, because the rules must still read at the same places and a flush must still not lay out. `edits-equal-fresh` found the tolerance itself with nightly seed 20261229 (558 cases, shrunk to 3 nodes and one insert). Pin: `size-within-yoga-tolerance.ts`. `tools/e2e/layout-exact.test.ts` holds the visible form of it, 2,000 rows.

### Results

Every planted bug of G1 to G5 and G7 is now caught by a tear rule at seed 1, shrinks, replays in a new process and passes without the plant (`bun tools/tear/replaced/run.ts <id>`). The number after each is the size of the shrunk app at seed 1. Each was also run with five other seeds (2 to 6). All five caught every one but `writer-anchor`, which four caught: at seed 5 none of the 27 cases made a bad anchor, and the run failed on the `edit:refused-anchor` share instead.

| Old proof | Rule that catches it | Nodes |
| --- | --- | --- |
| `writer-chunk-flush` | `small-buffer-equals-default` | 3 |
| `writer-overflow` | `dropped-batch-applies-nothing` | 4 |
| `writer-cycle`, `writer-anchor` | `edits-equal-fresh` | 1 |
| `writer-dead-node` | `edits-equal-fresh` | 2 |
| `writer-virtual-marker` | `valid-never-fails` | 1 |
| `events-buffer-full` | `overflow-counted` | 2 |
| `timers-starve` | `once-per-frame` | 2 |
| `timers-huge-delay` | `nothing-overdue` | 2 |
| `dev-bundle-missing` | `reload-leaves-nothing` | 2 |
| `damage-opacity-parent`, `damage-radius-clip`, `damage-bounds` | `retained-equals-full` | 3 |
| `damage-insert` | `retained-equals-full` | 4 |
| `damage-text-node-swap` | `retained-equals-full` | 2 |
| `damage-mark-cap` | `retained-equals-full` | 1042 (the cap is 1024 marks, so it cannot shrink further) |

What changed about the plants themselves:

- `insert-unmarked` changed nothing: the new child's own marks already covered it. It now drops the mark of a move, which is a real stale picture.
- `oversized-op-flushes-first` became harmless once a dropped batch also dropped its flushed chunks. `writer-overflow` now plants `oversized-op-skipped-silently`.
- `wasm-no-nesting-clamp` is now `wasm-nesting-clamp-differs` (3 ms where the engine has 4). With no clamp at all, a zero-delay interval stops the model's clock and a different assertion fails first.
- `damage-text-node-swap`, `damage-mark-cap` and `dev-bundle-missing` were always real bugs. The old rows do not catch them; the tear rules now do.

The per-commit plant step runs `op-after-flush-dropped`, `dropped-batch-kept`, `committed-batches-not-applied-first`, `refused-chunk-rejects-early`, `cycle-check-removed`, `opacity-parent-unmarked`, `event-overflow-uncounted` and `timer-starves-frame`. The others stay proofs only.

A product bug turned up (G2b). `OpWriter.discardBatch()` reset only its own cursors, so chunks already flushed to the engine applied with the next commit. The new `Host.discardChunks()` drops them. `pins/dropped-batch-keeps-chunks.ts` holds the shrunk case.

Review then found that a dropped batch still lost more than its own ops (G2c). Batches that commit from timers with no frame between share the buffer with the next one. The rule `dropped-batch-keeps-earlier` failed on WebAssembly and on the native host before the fix:

| Last batch | Read | Before the fix | After |
| --- | --- | --- | --- |
| fails with nothing flushed | none | earlier batches lost on both hosts | kept |
| fails after a flush | none, inside | earlier batches lost on native; WebAssembly reported `chunk_rejected` for an overflow | kept, reported as overflow |
| flushes and fits | none, inside | the batch that fits failed with `chunk_rejected` | applies, with the earlier ones |

Both hosts now apply what has committed before they flush or discard. A cut of the buffer and the chunks alone could not do it, because the engine takes no COMMIT in a chunk. `pins/batch-loses-earlier.ts` holds the shrunk case.

Applying first opened a second case (G2d). The engine kept a refused chunk until the next apply, and that apply reported a rejected batch, which stops the app. A `measure()` or `hitTest()` later in the same batch did this before the change too. Both hosts now apply nothing while a chunk of the batch being written is refused. A first fix made `apply_batch` wait, and the fuzz golden tree hash caught it: a raw writer then carried the refusal into its next batch. `pins/refused-chunk-stops-app.ts` holds the case.

The plants `committed-batches-not-applied-first` (WebAssembly host) and `refused-chunk-rejects-early` (native host) run in the per-commit plant step. Each is caught with a 1-node app at seeds 1 to 6. `dropped-batch-keeps-earlier` runs 50 cases, because with 25 a coverage share missed its threshold on some seeds.

`refused-chunk-drops-one-batch` passes the real chunk limit with 70 text writes of 250,000 letters. A host sends each as one letter and a count (`times`), and the app repeats it, so the writer and the engine get the same ops as before. Until 2026-12-28 the hosts sent the text itself: a launch script of about 17.5 MB. A debug `scx-app` took about 1.2 s to read it, because `read_file` (`engine/scx/src/js_app.cc`) reads one character at a time, and the rule once passed its hour in a nightly run. Measured on Windows with the nightly profile, 50 cases, seeds 20261228 and 20261229, two runs each, alternating: 63.0 to 72.5 s before and 21.1 to 30.3 s after (medians 1.28 and 0.43 s a case). 1,000 cases with seed 20261228 took 439 s. Keep megabytes out of a launch script.

The step that runs the refused batch is the slow one on JavaScriptCore, whose JIT is off in these executables (no `com.apple.security.cs.allow-jit` entitlement), and on a hosted Mac a step of the rule passed its 30 s limit (the message did not name the engine then). On JavaScriptCore the time was in the UTF-8 writer, which returned a pair for every letter; sending the texts from the launch script or making them in the app gave the same step time. Measured on an M3 Pro, debug, 70 texts of 250,000 letters: JavaScriptCore 6.4 s before and 0.78 s after, held to the slow cores (`taskpolicy -b`) 23.2 s before and 6.1 s after; V8 0.15 s before and 0.09 s after.

The first CI runs showed two jobs over or near their 4 minutes, which local runs did not show. The planted-bug job took about 310 s since the new plants of this part. It is now two jobs, `plants` (the property tests' plants) and `model-plants`; every plant still runs on every commit. The batch rules took 103 s on Windows CI, so each case now runs WebAssembly and native at the same time.

## Phase 3 M1: generated texts

Written before the code (D-18). Rules over generated texts, styles and line specs, run by `scx-text-lab-cli` natively and on WebAssembly: `wrap-fits`, `wrap-covers`, `mandatory-breaks-hold`, `bidi-levels-match-reference`, `relayout-equals-fresh`, `width-monotone`, `measure-is-pure`, `caret-on-boundary`, `layout-identical-across-hosts` (`props/text-layout.prop.test.ts`). What the engine itself can do wrong is listed in `tools/e2e/text-layout.test.ts` and `tools/e2e/text-caret.test.ts`.

| # | How the rules can prove nothing, or fail for a reason that is not the engine | Check |
| --- | --- | --- |
| X1 | Most texts are short Latin on one line, so no rule sees a break, a level or a cluster. [text-shares] | Labels for every text class (each script, each bidi control, each hard break, marks, emoji sequences, long words, white space alone) and for what came out (several lines, a word broken inside, a line with two directions, a hanging space). Each has a floor below the lowest share of six seeds. |
| X2 | The line spec is always the default. [spec-shares] | Labels for `wrap` none, each alignment, a cap, an ellipsis, a set line height, a set direction, width 0, and a width past the text. |
| X3 | The bidi oracle is the library under test, or shares a misreading with it. [oracle-independent] | The reference is written from UAX #9 in TypeScript and proven on every case of BidiTest.txt and BidiCharacterTest.txt in `[bidi-reference-proven]`. Part of the cases of the rule are taken from BidiCharacterTest.txt with the order the file gives. |
| X4 | The oracle for clusters is another Unicode version than the engine's, and a new character fails the rule. [cluster-oracle] | The generator draws from a fixed list of code points, all older than both. The full data is `[break-conformance]`. |
| X5 | Equal layouts are equal because both came from the cache. [fresh-is-empty] | The fresh side runs after `reset`, and the miss counters must show that it shaped. |
| X6 | The cached side never came from the cache. [cache-was-used] | The rule requires that the later layouts shaped nothing new. |
| X7 | `width-monotone` passes when every width gives one answer. [monotone-has-ends] | The chain of widths starts at 0, where each cluster has a line, and ends at no width, where each paragraph has one; both ends are checked. |
| X8 | A rule excuses a wide line too easily. [one-cluster-only] | The only excuse of `wrap-fits` is a line whose visible text is one cluster, or one glyph of several (a ligature). |
| X9 | Hosts agree because one of them did not run. [hosts-named] | The rule says which hosts ran. With one host, it is held to the checked-in hashes. |
| X10 | The hashes were written by a wrong build and hold the error. [hashes-reviewed] | The corpus is drawn by the generator, its hashes are written by one host and must be met by the others (Windows, macOS, WebAssembly), and the rules above run on the same texts. |
| X11 | A plant is not reached, or is caught by a rule of another kind. [plants-text] | Each rule has a plant that fails it at seed 1, shrinks and replays. |
| X12 | A planted bug is in a release build. [release-clean-text] | `release-clean.ts` looks for the name of every plant. |
| X13 | The rules or plants run in no CI job, or push a step over 240 s. [text-rules-run] | They are in the folders and lists that the existing steps run whole; their times are reported from CI. |
| X14 | A failure shows a text nobody can read. [text-failure] | The message has the text with every character that is not plain ASCII escaped, the style, the spec and the two values that differ. |

Each rule runs 100 cases at seed 1. The floors of the shares are in `props/text-layout.prop.test.ts`, each below the lowest share of seeds 1 to 6; the thinnest labels are an empty text and white space alone (3%), U+000A (4%) and U+000C (5%). The plants:

| Rule | Plants |
| --- | --- |
| `wrap-fits` | `wrap-off-by-one-cluster` breaks a line one cluster too late |
| `wrap-covers` | `line-drops-trailing-cluster` loses the cluster before a break |
| `mandatory-breaks-hold` | `linebreak-ignores-mandatory` |
| `bidi-levels-match-reference` | `bidi-skips-l2`; `bidi-orders-paragraph` takes a line's order from the whole paragraph |
| `relayout-equals-fresh` | `rebreak-keeps-old-align`; `ref-keeps-old-style` gives the old layout after a change of style |
| `width-monotone` | `line-cache-ignores-width` leaves the width out of the cache key |
| `measure-is-pure` | `measure-reads-last-width` |
| `caret-on-boundary` | `caret-mid-cluster` puts carets between the bytes of a cluster |
| `layout-identical-across-hosts` | `wasm-advance-rounds-down` loses 1/64 px of odd advances, on the native host, because no WebAssembly build has plants |

U+001C to U+001E are not generated, and the cases of BidiCharacterTest.txt with a paragraph separator before their end are left out: the engine's paragraphs end at the hard breaks of UAX #14, as `[bidi-conformance]` reads them too.

In CI the rules run in the `text` job of Windows and macOS (`test:props:text`) and in the ubuntu job (`test:props`, on WebAssembly alone). The plants run in the `text-plants` job of Windows and macOS (`test:tear:plant:text`); ubuntu has no native build and names each one that it skips.

`fixtures/text-hashes.json` has 120 cases that the generator drew at seed 1, kept so that a change of the generator does not change what is hashed. `SCX_UPDATE_TEXT_HASH=1` writes the hashes of the native host again, and the WebAssembly one must then meet them in the same run.

### What tear still cannot see

- `writer-frame-seq`: no rule, by decision (G6b).
- `writer-float-bits` and `writer-utf8-surrogate`: only the comparison with the C++ builder sees them.
- `overflow-counted` runs on the native host only, because the web host does not report dropped events.
- The thinnest new shares are `edit:refused-anchor`, `edit:refused-dead` and the `bundle-gone` reload (3%, 5% and 3% required). About one app in seven makes a bad anchor, so a seed can draw none in 27 cases, as seed 5 did.

## Step L1b: the service bridge (`service-settles-once`)

Written before the code (D-18). `models/services.tear.ts` runs random calls, cancels, timeouts, reloads, broken batches and shutdowns against the real `Bridge`, its real thread and real JS (`scx-services-model`, in builds with planted bugs only). The failures of the bridge itself are in the header of `tools/e2e/services.test.ts`; the rows here are what the model, its plants and the sanitizer runs can miss.

| # | How it can prove nothing | Check |
| --- | --- | --- |
| S1 | The two threads run freely, so a seed gives another run each time and a token does not replay. [one-thread-moves] | The program lets one thread move at a time. The service thread stops at named points and goes on when a step says so. |
| S2 | The orders that matter are never reached: a service thread that answers between the two halves of a timeout, a cancel, a closed session or a shutdown. [inside-steps] | The engine names a point between those halves, and a step says how far the service thread gets there. `cover` has a share for each. |
| S3 | A promise hides a second settle. [below-the-promise] | The app script counts what the host delivers for each id and whether anybody waited for it. |
| S4 | The model copies the code, and both are wrong in the same way. [rules-not-code] | The checks read what happened (calls made, methods begun and ended, answers delivered, promises settled) and hold the promises of the design against it. They hold no queue of their own for the order of events. |
| S5 | A wake is lost and nothing says so, because the program takes a turn anyway. [only-when-woken] | A turn runs only when the loop would run one. An answer that waits with no wake is a failure. |
| S6 | The time of the real clock decides whether a call is over its time. [own-clock] | The bridge takes its clock from the program, and a step moves it. |
| S7 | A run ends before the calls are settled, and an open promise looks like one that still waits. [drained] | Every run ends with a drain: the service thread runs on, the clock passes every limit, and then no call of a living script is open. |
| S8 | The service thread is stuck when the process ends, and the next run inherits it. [one-process-per-run] | One process per run. It ends through the same `finish()` as the app, and the host counts the ones that do not. |
| S9 | A plant is caught by another rule, or only at seed 1. [plant-fails-its-rule] | `proveModelPlant` wants the rule's own name. The other seeds are in the results. |
| S10 | A plant is in a release build. [plants-not-released] | `release-clean.ts` reads the names that begin with `service-` too. |
| S11 | The thread sanitizer sees no race because the points that keep the order also order the memory. [free-threads] | The sanitizer runs the service tests, where both threads run freely, and not the model. |
| S12 | The sanitizer does not watch our bridge. [planted-race] | A plant leaves one lock of the bridge out, and the run must report it in the outbox. |
| S13 | A sanitizer report is lost: the hung cases end without the exit code of the sanitizer. [report-is-read] | The tests read stderr for a report as well as the exit code. |
| S14 | A suppression written for V8 or Metal hides a race of ours. [no-suppression] | There is none. One that is needed is agreed first and names the library. |

Results (Windows, V8, 2027-01-01):

- 50 runs of at most 40 steps took 17 to 24 s for each of seeds 1 to 6, and every seed passed. Each `cover` floor is half of the lowest share of the six.
- Each of the ten plants failed its own rule and replayed at seed 1. The whole step (`bun run test:tear:plant:services`) took 44 s. Three were also run at seeds 2 to 6 with these weights, and failed their own rule each time: `service-answers-twice`, `service-timeout-marks-next` and `service-cancel-leaves-promise`.
- What ends a run (`close`, `drain`, `breakApp`) has a small weight from the first step. When it was not allowed before step 10, a counterexample could not shrink below that, and two plants took over two minutes each.
- `service-empty-unlocked` is not in the list of the model: with one thread at a time there is no race. It is for the thread sanitizer (`[race-reported]` in `tools/e2e/race.test.ts`).

## Phase 3 M7: edit sessions

Written before the code (D-18). `models/edit.tear.ts` runs random sessions on the real `scx::edit::EditState` (`scx-edit-cli`, natively and on WebAssembly): commands, typed and pasted text, selections, input method events, app writes and limits, in random order. After each step the whole state is compared with a reference model written from the rules of plans/phase-3-design.md, 4.5 (`gen/edit-checks.ts`). Rules: `edit-matches-model`, `undo-redo-roundtrip`, `text-always-valid`, `composition-never-in-text`, `value-echo-is-noop`, `stale-value-ignored`, `app-write-lands`. What the library itself can do wrong is listed in `tools/e2e/edit.test.ts`.

| # | How it can prove nothing | Check |
| --- | --- | --- |
| E1 | The reference is a copy of the C++ and has its mistakes. [written-from-rules] | It is written from the design's text in another shape: strings and arrays of clusters, a full copy of text and selection for each undo step, and no offsets kept up to date. Nothing in it is fast. |
| E2 | Its clusters and words come from the library under test. [own-segmenter] | They come from `Intl.Segmenter`. The generator draws from a fixed list of characters on which both agree (`gen/edit-texts.ts`, with what is left out and why); `[segmenters-agree]` in `tools/e2e/edit.test.ts` compares them on texts of the same generator. |
| E3 | Most sessions are typing at the end of a text, and the rare states are never reached. [edit-shares] | `cover` has a share for each: an undo that undid, a redo, a joined step, a composition that replaced a selection, one that was committed, cancelled and interrupted, a cut at each limit, an echo, a stale value, an app write that changed the text, and a second one after it. |
| E4 | Offsets are drawn at random and nearly always clamp. [offsets-in-reach] | They are drawn as small numbers, and some far outside. |
| E5 | The general comparison fails first, so a plant never proves its own rule. [own-rule-first] | For each operation the special rules are checked before `edit-matches-model`. |
| E6 | Undo and redo are only tried one at a time. [all-the-way] | One action undoes until nothing changes and then redoes until nothing changes. The texts on the way must be those of the steps, and the last one the text before. |
| E7 | The app's side of the value protocol is not simulated, so a value is never stale or always. [handled-seq] | The host keeps the `seq` of the last change the app has heard of, as JS does, and an action says how many events behind the app is. |
| E8 | One host does not run, and the model passes on the other. [hosts-named] | The sides are fixed when the file is loaded; without the native one the file fails to load on Windows and macOS (the Linux job of CI has only WebAssembly), and WebAssembly joins where it is built. |
| E9 | The planted bugs run on WebAssembly too, or only there. [plants-native] | Only native debug builds have them. The other side must stay equal to the model in the same run. |
| E10 | A plant is caught at seed 1 by luck. [other-seeds] | Each is also run at seeds 2 to 6, and the result is below. |
| E11 | The model passes on Windows and its process ends on macOS and Linux, because tear reads an action there with `node:readline`, which ends a line at U+2028 and U+2029 too. Found by CI. [separators-named] | An action has the names of the two characters (`gen/edit-texts.ts`), and the model refuses one that has the characters themselves, on every system. |
| E12 | A label counts what only looks like its state: an insert that cleaning emptied was "cut by a limit", so the share was met by sessions that no limit touched. Found in review. [cuts-are-cuts] | A label for each of the two limits asks whether that limit alone takes less than the clean text. A table in `tools/e2e/edit.test.ts` holds the labels. |
| E13 | The model passes a text only as a string of its own, and a field that is given a view of itself reads freed memory. Found in review. [own-text] | The action `itself` inserts the field's own text, selection or preedit, which the program passes as the view. |

Results (2027-01-01, Windows): at 50 runs each, all eight plants fail with their own rule at seeds 1 to 6 and shrink to 2 to 6 steps. 50 runs take 8 s with both hosts.

What the model found in the engine before the first release of the library: Up in a single-line field collapsed a selection, and a word step stopped before a flag after another flag's letter with a mark (`🇸` + U+0308 + `🇪🇸`), where UAX #29 ends the word inside the cluster. What it found in libunibreak 8.0.1: a word break after the quote of `ש'a`, which rules WB6 and WB7 forbid. That one is left alone; `[segmenters-agree]` holds the difference, and the texts of the model have no "'".
