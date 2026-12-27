# Tear T5: which old tests the tear rules replace

Evidence: `bun tools/tear/replaced/run.ts [id ...]` plants the bug (a TypeScript source patch written for the run and put back, or a C++ plant compiled into the debug build, chosen with `SCX_PLANT_BUG`), runs the old rows and the per-commit tear rule (seed 1, 100 cases or 50 runs), then a clean baseline, then replays the token. Raw results: `artifacts/tear/t5/replaced/<id>.json` (not committed). Plants are in `tools/tear/replaced/proofs.ts` (TypeScript) and `engine/core/include/scx/core/planted.h` (C++, debug and asan builds only; `SCX_PLANT_PROOF=1` lets the preload skip names that only the proofs know). None runs in a per-commit step.

No test was deleted or weakened by this change. The owner decided (D-65): no old test is deleted, the "can go" rows included, and tear is to be taught the bugs it missed. A verdict here records what was proven, nothing more. Rule: both the old row and the tear rule must fail with the same kind of symptom, on every backend the old row ran on; otherwise keep.

## Totals

25 proofs run: **5 can go**, **13 caught now** (tear reaches the bug since T5 part 3; deleting the old row was not judged), **4 keep** (the tear rule checks less or is blind), **3 unclear** (the old row does not catch the plant, though tear now does). Tear fails on the planted bug in 24 of the 25; `writer-frame-seq` is the one it does not. Test time saved if the 5 "can go" rows were deleted is small. It was measured for the first 4 only: their clean runs take under 2 s in total (the dev row's process ran 30 s only with the plant, while it waited for a reload that never came). The real value of deleting is little time; it is fewer places to keep in step.

## Table

Old = the old row(s) with the plant; Tear = the per-commit rule with the plant.

| proof | plant | old test | tear | verdict | reason |
|---|---|---|---|---|---|
| damage-bounds | bounds-not-invalidated | FAIL (1) | FAIL retained-equals-full (replays) | caught now | retained-equals-full fails (culling off changes the picture, 3 nodes); the clean run passes and the token replays. |
| damage-insert | insert-unmarked | FAIL (1) | FAIL retained-equals-full (replays) | caught now | The plant changed nothing before; it now drops the mark of a move. One of the three old rows fails, and retained-equals-full fails (damage check, 4 nodes); the clean run passes and the token replays. |
| damage-layout-shift | layout-shift-unmarked | FAIL (1) | FAIL retained-equals-full: scx-app --drive refused step 6 {"step":"snap"}:  `************************…` (replays) | can go | Old [layout-shift] fails; retained-equals-full fails with "an instance outside the marked ranges changed" and the token replays. Same kind of symptom (damage check). Only this row; the file keeps its other rows. |
| damage-mark-cap | mark-cap-drops-marks | pass | FAIL retained-equals-full (replays) | unclear | The old rows do not catch the plant (0 of 2). retained-equals-full now does (damage check, 1042 nodes, as the cap is 1024 marks); the clean run passes and the token replays. |
| damage-opacity-parent | opacity-parent-unmarked | FAIL (1) | FAIL retained-equals-full (replays) | caught now | retained-equals-full fails (damage check, 3 nodes); the clean run passes and the token replays. |
| damage-radius-clip | radius-clip-unmarked | FAIL (1) | FAIL retained-equals-full (replays) | caught now | retained-equals-full fails (damage check, 3 nodes); the clean run passes and the token replays. |
| damage-text-node-swap | text-node-swap-unmarked | pass | FAIL retained-equals-full (replays) | unclear | The old row does not catch the plant (0 of 1). retained-equals-full now does (damage check, 2 nodes); the clean run passes and the token replays. |
| dev-bundle-missing | missing-bundle-reloads | pass | FAIL reload-leaves-nothing (replays) | unclear | The old row does not catch the plant (0 of 1). reload-leaves-nothing now does (a gone bundle reported "retry"); the clean run passes and the token replays. |
| dev-same-size | stamp-ignores-mtime | FAIL (1) | FAIL reload-leaves-nothing: [tree-equals-fresh] [native-v8] a ok bundle of  `************************…` (replays) | can go | Old [same-size-saves] fails (30.7 s for the process); reload-leaves-nothing fails ([tree-equals-fresh], an equal-size save reported "unchanged") in 6.2 s and replays. |
| events-buffer-full | event-overflow-uncounted | FAIL (1) | FAIL overflow-counted (replays) | caught now | overflow-counted fails (1030 taps, 1024 presses, 0 counted as dropped); the clean run passes and the token replays. Native host only: the web host does not report dropped events. |
| timers-huge-delay | timer-huge-delay-unclamped | FAIL (1) | FAIL nothing-overdue (replays) | caught now | nothing-overdue fails (a delay of 2^40 ms was left unrun); the clean run passes and the token replays. |
| timers-starve | timer-starves-frame | FAIL (1) | FAIL once-per-frame (replays) | caught now | once-per-frame fails (a zero-delay interval ran twice in one frame); the clean run passes and the token replays. |
| writer-anchor | anchor-check-removed | FAIL (1) | FAIL edits-equal-fresh (replays) | caught now | edits-equal-fresh fails (the insert was accepted, 1 node); the clean run passes and the token replays. |
| writer-chunk-flush | op-after-flush-dropped | FAIL (1) | FAIL small-buffer-equals-default (replays) | caught now | small-buffer-equals-default fails (unknown_id on insert, 3 nodes); the clean run passes and the token replays. |
| writer-cycle | cycle-check-removed | FAIL (1) | FAIL edits-equal-fresh (replays) | caught now | edits-equal-fresh fails (the insert was accepted, 1 node); the clean run passes and the token replays. |
| writer-dead-node | dead-node-check-removed | FAIL (1) | FAIL edits-equal-fresh (replays) | caught now | edits-equal-fresh fails (the insert was accepted, 2 nodes); the clean run passes and the token replays. |
| writer-float-bits | float-low-bit-flipped | FAIL (1) | FAIL scx-app ended (code null) while a step was waiting: scx-gen: C:\Users\ `************************…` (no replay) | keep | Old row fails; tear only fails through backends-agree-cpp with a different symptom (scx-gen refused the spec). Every mount backend shares one writer, so valid-never-fails/backends-agree cannot see a flipped bit. Lost: float bit-exactness. |
| writer-frame-seq | frame-seq-jumps-by-two | FAIL (1) | pass (blind) | keep | Tear exit 0, by decision: the engine only asks that frame numbers rise, and a rule that expects steps of one would copy the writer. |
| writer-id-reuse | id-reused-same-generation | FAIL (1) | FAIL edits-equal-fresh: the reused id is refused (replays) | can go | The first pass did not replay: two WebAssembly runs could be alive at once and share the page globals, so a case passed or failed by timing. Fixed in the harness. The shrunk failure is now reported as the native side's `scxNextEdit reported an error`, not as the rule's own "the engine refused a batch" text. |
| writer-overflow | oversized-op-skipped-silently | FAIL (1) | FAIL dropped-batch-applies-nothing (replays) | caught now | dropped-batch-applies-nothing fails (no overflow reported, 4 nodes); the clean run passes and the token replays. The first plant of this row became harmless once a dropped batch also dropped its flushed chunks, so the plant is new. |
| writer-prop-kind | color-written-as-u32 | FAIL (1) | FAIL valid-writes-apply: fill = "#000000" (style entry): the engine refused `************************…` (replays) | can go | The wrong op for a prop is refused by the decoder: valid-writes-apply fails (prop_type_mismatch) and replays. |
| writer-utf8-surrogate | lone-high-surrogate-as-question-mark | FAIL (1) | FAIL backends-agree-cpp: gen: its tree differs from native-v8's (ids and em `************************…` (replays) | keep | Mount rules exit 0; only backends-agree-cpp fails (tree differs from the C++ builder), at the whole-tree level, not the byte. Replay not verified for this symptom. |
| writer-utf8 | four-byte-written-as-three | FAIL (1) | FAIL valid-never-fails: wasm: the engine refused a batch: bad_utf8 op 2 (cr `************************…` (replays) | keep | Four-byte case is caught (valid-never-fails, bad_utf8, replays), but the row also holds the lone-surrogate case (see writer-utf8-surrogate), which only the C++-builder comparison sees, with a different symptom. Keep the row; the 4-byte part alone could go. |
| writer-virtual-marker | marker-sent-to-engine | FAIL (1) | FAIL valid-never-fails (replays) | caught now | valid-never-fails fails (invalid_id on insert, 1 node); the clean run passes and the token replays. |
| writer-word-count | op-longer-than-8-words-miscounted | FAIL (1) | FAIL valid-never-fails: wasm: the engine refused a batch: zero_word_count o `************************…` (replays) | can go | A 9+-word op with a wrong word count makes the decoder refuse the batch: valid-never-fails fails with zero_word_count and replays. |

## Rule rows not proven in this pass (verdict: keep, nothing was run)

No plant of their kind was run, so the proposal is to keep all of them: reconcile.test.ts rows 1 to 13 and the ticker, shorthands.test.ts rows, text-cache.test.ts rows 1, 2, 3, 6, clip-transform [live-clip], [clip-change], [stale-id], [bad-point], damage rows 17 to 25 not listed above, cards.test.ts row 9 and cards-solid row 7 (buffer size), hello-script row 6 (byte-identical runs), the events.test.ts rows [stale-node], [handler-destroys], [handler-throws], [listen-drift], [hit-table-solid], [read-after-write], [reads-signature], [prop-checks], [rejected-batch], the timers.test.ts rows [timer-order], [timer-throws], [performance-now] and the dev.test.ts rows [rapid-rewrites], [throw-at-load], [old-timers-silent], [broken-recovers], [first-frame-whole]. The C++ reconcile plants (`reconcile-text-not-updated`, `reconcile-keyed-recreates`, `reconcile-type-change-kept`) are compiled in and ready, but no old row was run against them. This is what the next pass does.

## Blind spots of the tear rules found

T5 part 3 closed the ones found first: the op buffer overflow, the refused edits, the repaint cases, the zero-delay interval and the huge delay, the dropped events, the empty slot and the missing bundle (tools/tear/README.md, "T5 part 3"). What is left:

- `writer-frame-seq`: no rule, by decision.
- `writer-float-bits` and `writer-utf8-surrogate`: every mount backend shares one writer, so only the comparison with the C++ builder sees them, at the level of the whole tree. The float-bits token does not replay.
- `overflow-counted` runs on the native host only, because the web host does not report dropped events.
- Fixed earlier: the `writer-id-reuse` token did not replay because WebAssembly runs overlapped. Five runs in a row with seed 1 and `PBT_FAILURE_DIR=none` then printed the same token, and it failed the same way in five new processes.

## What the first nightly runs found (2026-12-23 and 2026-12-24 seeds)

1. `hit-agrees-with-boxes`: a box edge at 50 plus 9.3e-10. The rule's point filter called it whole (tolerance 1e-9); the engine adds in float32. A rule bug, fixed in the filter and pinned (`pins/hit-edge-at-tiny-offset.ts`).
2. `retained-equals-full`: "scx-app ended (code null)" after 549 cases: the 900 s limit of one rule on a hosted Windows runner (235 ms a snapshot on the software adapter). A harness limit, now one hour in the nightly profile. The token passes locally.
3. The reload model, `press-is-the-hit`: down on a Pressable, tap elsewhere, up on the Pressable. The engine's down replaces the held press; the model kept it. A model bug, fixed in `gen/input-plan.ts` and pinned by `gen/input-plan.test.ts`.
4. `translate-invariant`, rounded box (radius 3, clip) moved one pixel down: one pixel differs by one channel level at (22, 1) on the hosted Windows software adapter (WARP); the token passes on a real GPU. Decided and done (D-64): moved content may differ by 2 levels per channel with no pixel over that. The rules that move nothing stay byte-exact.

## The three timing rows on slow hosted macOS

`[idle-no-js]`, `[no-dev-no-cost]` and `[timer-wakes-loop]` failed on hosted macOS runners because they measured CPU percentage or wall time on a shared, slow host.

Decided and done (D-65): in CI they check counts (wakes the app asked for, deadlines, JS entries, frames). The CPU and time limits keep their values and are checked outside CI. See `tools/tear/README.md`, "Timing rows". macOS CI now runs on a schedule (`.github/workflows/macos.yml`).
