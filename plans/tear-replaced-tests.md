# Tear T5: which old tests the tear rules replace

Evidence: `bun tools/tear/replaced/run.ts [id ...]` plants the bug (a TypeScript source patch written for the run and put back, or a C++ plant compiled into the debug build, chosen with `SCX_PLANT_BUG`), runs the old rows and the per-commit tear rule (seed 1, 100 cases or 50 runs), then a clean baseline, then replays the token. Raw results: `artifacts/tear/t5/replaced/<id>.json` (not committed). Plants are in `tools/tear/replaced/proofs.ts` (TypeScript) and `engine/core/include/scx/core/planted.h` (C++, debug and asan builds only; `SCX_PLANT_PROOF=1` lets the preload skip names that only the proofs know). None runs in a per-commit step.

No test was deleted or weakened by this change. A verdict is a proposal for the owner. Rule: both the old row and the tear rule must fail with the same kind of symptom, on every backend the old row ran on; otherwise keep.

## Totals

25 proofs run: **4 can go**, **16 keep** (the tear rule is blind or checks less), **5 unclear** (the plant was not caught by the old row, or the token does not replay). Test time saved if the 4 "can go" rows were deleted: a few seconds of old-test time per run (the clean runs of those rows take under 2 s in total; the dev row's process ran 30 s only with the plant, while it waited for a reload that never came). The real value of deleting is little time; it is fewer places to keep in step.

## Table

Old = the old row(s) with the plant; Tear = the per-commit rule with the plant.

| proof | plant | old test | tear | verdict | reason |
|---|---|---|---|---|---|
| damage-bounds | bounds-not-invalidated | FAIL (1) | pass (blind) | keep | Old fails (1 of 2); retained-equals-full exit 0. |
| damage-insert | insert-unmarked | pass | pass (blind) | unclear | The plant is caught by none of [slot-reuse], [reparent], [two-changes] (0 of 3 failed): the plant does not hit those rows, so nothing is proven. |
| damage-layout-shift | layout-shift-unmarked | FAIL (1) | FAIL retained-equals-full: scx-app --drive refused step 6 {"step":"snap"}:  `************************…` (replays) | can go | Old [layout-shift] fails; retained-equals-full fails with "an instance outside the marked ranges changed" and the token replays. Same kind of symptom (damage check). Only this row; the file keeps its other rows. |
| damage-mark-cap | mark-cap-drops-marks | pass | pass (blind) | unclear | The plant is not caught by [cap] or [mass-change]: nothing is proven. |
| damage-opacity-parent | opacity-parent-unmarked | FAIL (1) | pass (blind) | keep | Old row fails; retained-equals-full exit 0 (100 cases at seed 1 do not reach a parent opacity change over an unchanged child with a retained frame). |
| damage-radius-clip | radius-clip-unmarked | FAIL (1) | pass (blind) | keep | Old row fails; retained-equals-full exit 0. |
| damage-text-node-swap | text-node-swap-unmarked | pass | pass (blind) | unclear | The plant is not caught by the old row (0 of 1): nothing is proven. |
| dev-bundle-missing | missing-bundle-reloads | pass | pass (blind) | unclear | The plant is not caught by the old row (0 of 1): nothing is proven. |
| dev-same-size | stamp-ignores-mtime | FAIL (1) | FAIL reload-leaves-nothing: [tree-equals-fresh] [native-v8] a ok bundle of  `************************…` (replays) | can go | Old [same-size-saves] fails (30.7 s for the process); reload-leaves-nothing fails ([tree-equals-fresh], an equal-size save reported "unchanged") in 6.2 s and replays. |
| events-buffer-full | event-overflow-uncounted | FAIL (1) | pass (blind) | keep | Old [buffer-full] fails; no model reads the dropped-record count (exit 0). Lost: overflow counting. |
| timers-huge-delay | timer-huge-delay-unclamped | FAIL (1) | pass (blind) | keep | Old [timer-bad-args] fails; the timer model exit 0: delays are generated within a sane range. |
| timers-starve | timer-starves-frame | FAIL (1) | pass (blind) | keep | Old [timer-starve] fails; the timer model (50 runs) exit 0: it never sets a zero-delay interval that re-arms. |
| writer-anchor | anchor-check-removed | FAIL (1) | pass (blind) | keep | Tear exit 0: the generator makes no bad anchor. |
| writer-chunk-flush | op-after-flush-dropped | FAIL (1) | pass (blind) | keep | Tear exit 0: no generated app overflows the buffer, so the flush path is never exercised by the rules. Lost: ops across several flushed chunks. |
| writer-cycle | cycle-check-removed | FAIL (1) | pass (blind) | keep | Tear exit 0: the generator makes no insert into a descendant (no throwing edit). |
| writer-dead-node | dead-node-check-removed | FAIL (1) | pass (blind) | keep | Tear exit 0: the generator never reinserts a removed node. |
| writer-float-bits | float-low-bit-flipped | FAIL (1) | FAIL scx-app ended (code null) while a step was waiting: scx-gen: C:\Users\ `************************…` (no replay) | keep | Old row fails; tear only fails through backends-agree-cpp with a different symptom (scx-gen refused the spec). Every mount backend shares one writer, so valid-never-fails/backends-agree cannot see a flipped bit. Lost: float bit-exactness. |
| writer-frame-seq | frame-seq-jumps-by-two | FAIL (1) | pass (blind) | keep | Tear exit 0: the decoder only needs a rising number, so no rule sees a jump by two. |
| writer-id-reuse | id-reused-same-generation | FAIL (1) | FAIL edits-equal-fresh: wasm: the engine refused a batch: id_in_use op 5 (c `************************…` (no replay) | unclear | edits-equal-fresh fails (id_in_use) in the full run, but the token does not replay and the same seed gave different token lengths on two runs: a nondeterminism in the harness, to investigate before this row can go. |
| writer-overflow | oversized-op-flushes-first | FAIL (1) | pass (blind) | keep | Tear exit 0: the generator never makes an op that cannot fit. |
| writer-prop-kind | color-written-as-u32 | FAIL (1) | FAIL valid-writes-apply: fill = "#000000" (style entry): the engine refused `************************…` (replays) | can go | The wrong op for a prop is refused by the decoder: valid-writes-apply fails (prop_type_mismatch) and replays. |
| writer-utf8-surrogate | lone-high-surrogate-as-question-mark | FAIL (1) | FAIL backends-agree-cpp: gen: its tree differs from native-v8's (ids and em `************************…` (replays) | keep | Mount rules exit 0; only backends-agree-cpp fails (tree differs from the C++ builder), at the whole-tree level, not the byte. Replay not verified for this symptom. |
| writer-utf8 | four-byte-written-as-three | FAIL (1) | FAIL valid-never-fails: wasm: the engine refused a batch: bad_utf8 op 2 (cr `************************…` (replays) | keep | Four-byte case is caught (valid-never-fails, bad_utf8, replays), but the row also holds the lone-surrogate case (see writer-utf8-surrogate), which only the C++-builder comparison sees, with a different symptom. Keep the row; the 4-byte part alone could go. |
| writer-virtual-marker | marker-sent-to-engine | FAIL (1) | pass (blind) | keep | Tear exit 0: a marker sent to the engine changes no tree the rules compare. |
| writer-word-count | op-longer-than-8-words-miscounted | FAIL (1) | FAIL valid-never-fails: wasm: the engine refused a batch: zero_word_count o `************************…` (replays) | can go | A 9+-word op with a wrong word count makes the decoder refuse the batch: valid-never-fails fails with zero_word_count and replays. |

## Rule rows not proven in this pass (verdict: keep, nothing was run)

No plant of their kind was run, so the proposal is to keep all of them: reconcile.test.ts rows 1 to 13 and the ticker, shorthands.test.ts rows, text-cache.test.ts rows 1, 2, 3, 6, clip-transform [live-clip], [clip-change], [stale-id], [bad-point], damage rows 17 to 25 not listed above, cards.test.ts row 9 and cards-solid row 7 (buffer size), hello-script row 6 (byte-identical runs), the events.test.ts rows [stale-node], [handler-destroys], [handler-throws], [listen-drift], [hit-table-solid], [read-after-write], [reads-signature], [prop-checks], [rejected-batch], the timers.test.ts rows [timer-order], [timer-throws], [performance-now] and the dev.test.ts rows [rapid-rewrites], [throw-at-load], [old-timers-silent], [broken-recovers], [first-frame-whole]. The C++ reconcile plants (`reconcile-text-not-updated`, `reconcile-keyed-recreates`, `reconcile-type-change-kept`) are compiled in and ready, but no old row was run against them. This is what the next pass does.

## Blind spots of the tear rules found

- The generator never overflows the op buffer, never throws a bad edit (cycle, anchor, dead node), and never repeats a retained-frame change large enough for the damage rows above.
- `retained-equals-full` at 100 cases does not reach parent opacity, radius-under-clip or bounds changes.
- The timer model never makes a zero-delay re-arming interval or a huge delay; no model reads the event overflow count.
- `edits-equal-fresh` failed for `writer-id-reuse` with a token that does not replay: a harness nondeterminism, not fixed here.

## What the first nightly runs found (2026-12-23 and 2026-12-24 seeds)

1. `hit-agrees-with-boxes`: a box edge at 50 plus 9.3e-10. The rule's point filter called it whole (tolerance 1e-9); the engine adds in float32. A rule bug, fixed in the filter and pinned (`pins/hit-edge-at-tiny-offset.ts`).
2. `retained-equals-full`: "scx-app ended (code null)" after 549 cases: the 900 s limit of one rule on a hosted Windows runner (235 ms a snapshot on the software adapter). A harness limit, now one hour in the nightly profile. The token passes locally.
3. The reload model, `press-is-the-hit`: down on a Pressable, tap elsewhere, up on the Pressable. The engine's down replaces the held press; the model kept it. A model bug, fixed in `gen/input-plan.ts` and pinned by `gen/input-plan.test.ts`.
4. **Not fixed:** `translate-invariant`, rounded box (radius 3, clip) moved one pixel down: one pixel differs by one channel level at (22, 1) on the hosted Windows software adapter (WARP); the token passes on a real GPU. The rule compares exactly. This is the per-adapter pixel difference that D-64 puts out of scope here, so the rule is left exact and the Windows nightly stays red until the owner decides a tolerance or a per-adapter cap.

## The three timing rows on slow hosted macOS

`[idle-no-js]`, `[no-dev-no-cost]` and `[timer-wakes-loop]` fail on hosted macOS runners because they measure CPU percentage or wall time on a shared, slow host. Budgets are not changed here.

Options: (1) count JS entries and wakeups, not CPU percent, as Rune counts instructions: the engine already reports JS entries (`[drive-js-entries]`), so `[idle-no-js]` can assert zero entries and `[timer-wakes-loop]` can assert the number of wakes and frames of a fixed run; (2) keep the CPU row as a local, non-CI check; (3) a looser budget on hosted macOS only (not recommended, it hides regressions). **Recommendation: option 1**, with the CPU percentage kept as a report, not a gate. Not implemented; it changes the rows, so it needs the owner's accept.
