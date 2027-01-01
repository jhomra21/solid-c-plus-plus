# Handoff: where the work stands (2027-01-01)

When the owner says "continue", start at "Next steps". Read `AGENTS.md`, `docs/decisions.md` (D-61 to D-74) and `plans/phase-2-report.md` first.

## State

- Phase 1 is closed (D-60). Phase 2 is closed (D-72); its design is `plans/phase-2-design.md` (D-61).
- Phase 2 milestones M1 to M6, the tear milestones T0 to T5 (D-63) and the Yoga patch (D-67) are merged on `master`.
- M7, the performance check against 89341b1, is done on Windows, in Helium and on the Mac: every limit holds. The numbers are in `plans/phase-2-report.md`. The raw files are not committed: `artifacts/bench/phase-2/m7/` on the PC and `artifacts/archive/m7-mac/` in the Mac checkout, which is the only copy of the Mac results.
- The CPU reference renderer (D-64): R0 to R4 are merged on `master` (9aa73b0, CI run 53067435792; hosted macOS run 53065367751 on the same code). Speed on the PC, base 52f692e against 9aa73b0, shows no change: paint p95 over six alternating rounds 1.06 and 1.04 ms (static), 1.16 and 1.12 ms (64 touched boxes); first frame 143.8 and 143.5 ms (hello-solid); private working set of the stress app 97.6 and 97.4 MB. Not timed on the Mac. The raw files are in `artifacts/bench/ref-r4/` on the PC (not committed). `REF_REPORT_LAST_DAY` in `native.yml` is 2027-01-08: through that day the picture rule and its plants only report on hosted macOS, after it they can fail the build there.
- R5 of the reference renderer, the rule `instances-match-tree`, is merged (daea0e6, CI run 53175082797). In the hosted macOS run 53175082427 every job but `tear ref-plants` passed; GitHub had no machine for that one in three attempts. It passed on d9f7b6b (run 53116502267), which differs only in the border line of `paint.cc` and a number in `docs/decisions.md`. Check it in the next scheduled macOS run on master. The drawing cases it settled are in D-64. Speed on the PC against ddb35d3: its first version made paint p50 3% slower in the static scene (0.432 and 0.445 ms, slower in 6 of 6 rounds), because MSVC turns `std::min` of a list into a library call; bd07d7b fixes that. With the fix p50 is level: slower in 3 of 12 rounds in each of the two paint scenes. Both of those runs were disturbed by other programs, so their p95 says little. Measured before the fix: stress scenes level over three rounds (p95 0.640 and 0.631 ms signals, 0.545 and 0.531 ms live), first frame 142.9 and 141.9 ms (hello-solid), private working set of the stress app 99.2 and 97.6 MB (one run each). Not timed on the Mac. The raw files are in `artifacts/bench/ref-r5/` on the PC (not committed).
- fd20c74 is merged: a window event that arrives while the macOS loop sleeps now wakes it. Before, a restored or uncovered window could stay undrawn.
- a038e4e is merged: a pixel takes its place in a box from its own position, not from an interpolated value (D-64, D-68). It closed the three open corpus findings and most of the error on very tall boxes.
- L1a, the search and answers of Scx-launch in plain TypeScript, is merged (758d7d0): CI run 53072805827 and the `check` job of the hosted macOS run 53072814777 are green. Its slowest known question takes 0.65 ms in our V8 on the PC (one run).
- Phase 3 M0, the schema, is merged (ddb35d3, CI run 53073209886). Speed on the PC against 9aa73b0 shows no change: frame p95 over eight alternating rounds 0.720 and 0.719 ms (signals), 0.590 and 0.593 ms (live); first frame 143.9 and 144.2 ms (hello-solid); private working set of the stress app 97.6 and 97.6 MB. Not timed on the Mac. The raw files are in `artifacts/bench/p3-m0/` on the PC (not committed).
- L1b, the service bridge (D-74), is merged (8b6fb85, CI run 53203468323): typed C++ services that JS calls, on one background thread, in `engine/services` (its README has the rules for a service). The branch before the rebase, d579b42, passed every hosted macOS job (53191038748); the merged commit's own macOS run is 53203465719, which was still waiting for machines at the merge. Speed on the PC against ddb35d3 shows no change: paint p50 over six alternating rounds 0.468 and 0.469 ms (static), 0.513 and 0.512 ms (64 touched boxes); stress p95 over three rounds 0.705 and 0.686 ms (signals), 0.578 and 0.577 ms (live); first frame 141.9 and 142.2 ms (hello-solid); private working set of the stress app 98.1 and 97.5 MB (one run each). A hello-solid executable is 70 KB larger. Not timed on the Mac. The raw files are in `artifacts/bench/l1b/` on the PC (not committed).

## Next steps

1. On the Mac, run the nightly once (`bun run test:tear:nightly`) at the next milestone: the six nightly-only plants of the picture rule have never run on the M3 Pro. Everything else of R0 to R4 passed there on 9aa73b0 (`tools/ref/README.md`, "Measuring on a Mac"). R5 has run on hosted macOS only.
2. Phase 3 (text, editing, IME): the design is `plans/phase-3-design.md`. The owner approved it (D-73). Work in the order of its section 6: M0, M1, M2, M4, M6, M7, M8 and M11 first, because the launcher's step L1 needs them (D-71, `plans/launcher.md`). L1's design is `plans/launcher-l1-design.md`; its questions are answered (D-74) and Fable's review is worked in. M1 (paragraph layout) is being built on `ci/p3-m1-paragraph`, in two stages with a review between them. Of the launcher, L1a and L1b are merged, and L1c (the services for the installed apps and for storage) is next. A branch that adds planted bugs or CI steps conflicts with the others in `native.yml`, `tools/tear/run.ts` and `release-clean.ts`: keep both sides.

## Rules that are easy to miss

- **PC:** at most 8 logical cores for all our work together, 6 while the owner is using it (D-69). `SCX_JOBS` sets the number of processes.
- **PC queue:** when more than one worker builds on the PC, every heavy command goes through `artifacts/pc-slot.ps1` (not committed). It runs one at a time, sets the 6-core limit and logs to `artifacts/pc-slot.log`. Measurements take the slot with `-Measure`.
- **Timing:** nothing else may run on the PC during a measurement, including other projects' work. `artifacts/bench/phase-2/m7/run.ps1` waits for a quiet PC and logs other programs that use the CPU.
- **A/B of two builds:** a release executable loads the Solid runtime from its own build folder. Do not rebuild either folder during a measurement.
- **Web:** rebuild wasm-release and run `web:build` before lint and E2E. Stale web builds cause false failures.
- **Merging:** fast-forward only, on the exact commit that is green in CI (D-70). Markdown-only commits start no CI (D-68).
- **Telling a running worker to stop:** a message with `mode: "steer"` may not reach it. On 2026-12-31 a worker ran tests for 45 minutes during a hold, because it never saw the message. Send it with `mode: "restart"`, then check the list of running processes. Do not rely on the worker's silence.
- **Mac:** the checkout is `/Users/juan/Documents/solid-c-plus-plus`. Other projects share the machine, so heavy steps go through `~/.factory/bin/heavy-slot.sh`, one at a time and in the foreground. Honor `/tmp/quiet-mac.lock`. Gated runs use `--bench-clock warm`. The Mac sleeps with its lid closed.

## Kept branches and worktrees

- `ci/tall-box-edges`: the parked fix for very tall boxes (D-68).
- `ci/merge-three` (6af113e): the commit that the Mac checks in D-67 ran on.
- Worktree `scx-baseline-p1` (89341b1): the base build of M7.

## Open items

They are listed at the end of `plans/phase-2-report.md`. Small ones that are only here:

- **Our V8 and the browser disagree on text functions** (found 2026-12-31, win-release). V8 is built without `Intl` (D-29), so natively `normalize()` returns its input unchanged, `toLowerCase()` and probably `toUpperCase()` change ASCII letters only, and `localeCompare()` compares code units. None of them reports an error. The same app code gives other results in the browser. It needs a decision before an app depends on them: correct these functions in the Solid runtime with generated tables, build V8 with `Intl`, or document it. Sizes are not measured.
- `scx dev` exits with 143 on SIGINT, not 130. It is cosmetic; the host still exits.
- Tests leave `scx-*` folders in the temporary directory.
- On hosted macOS, the tear steps of the job `ref-plants` take about 4 minutes together since L1b, the limit for a job. Move one of them before adding another.
- One asan crash with no known cause (CI run 52855139185, first attempt, 2026-12-30, hosted Windows, WARP on D3D11, `damage.test.ts` `[hello-tap]`): inside Dawn's shader compiler, while `Renderer::copy_to_readback` made it compile its texture-to-buffer shader. The first 8 bytes of Tint's `ProgramBuilder`, an object on the main thread's stack, held 0x15b instead of a pointer. Our callbacks that take a stack pointer are all waited for, and the shader cache checks its sizes. The rerun passed, and so did 4,000 runs of the same script under asan on WARP on the PC. The log and the loop are in `artifacts/findings/asan-52855139185` (not committed). If it comes back, compare the overwritten address and value.
- `describe (id 1): host timed out after 10s` in a tear model run (`tools/tear/README.md`, row 25; twice on Windows CI, last in run 52843425510): the host started within 32 ms and was still importing the model 10 s later. Slow first reads are not the reason: the same import, first thing on a fresh runner, takes 0.1 s (run 52860425823), and 450 starts on the PC had no timeout. The cause is unknown. The next failure will say whether the host was reading its files or running them.
- `error: bun: The system cannot find the file specified. (os error 2)` from tear on Windows CI (run 52869990969, `model-plants`; a similar one in 52333116245): tear could not start `bun`, although it had just started it many times in the same run. The cause is unknown.
- `absolute-is-independent` failed once with "3 trials exceeded slow_case_ms (2000ms)" on hosted Windows (run 52869985540, first attempt); the rerun passed. The runner was probably slow. If it comes back, measure the cost of a case before touching the limit.
