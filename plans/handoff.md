# Handoff: where the work stands (2026-12-30)

When the owner says "continue", start at "Next steps". Read `AGENTS.md`, `docs/decisions.md` (D-61 to D-71) and `plans/phase-2-report.md` first.

## State

- Phase 1 is closed (D-60). Phase 2 follows `plans/phase-2-design.md`, accepted as D-61.
- Phase 2 milestones M1 to M6, the tear milestones T0 to T5 (D-63) and the Yoga patch (D-67) are merged on `master`.
- M7, the performance check, is done on Windows and in Helium against 89341b1: every limit holds. The numbers are in `plans/phase-2-report.md`, the raw files in `artifacts/bench/phase-2/m7/` (not committed).
- M7 is not done on the Mac.
- fd20c74 is merged: a window event that arrives while the macOS loop sleeps now wakes it. Before, a restored or uncovered window could stay undrawn.
- a038e4e is merged: a pixel takes its place in a box from its own position, not from an interpolated value (D-64, D-68). It closed the three open corpus findings and most of the error on very tall boxes.

## Next steps

1. Compare Metal with the picture corpus of a038e4e (`corpus-a038e4e.scxc` on the temporary branch `ci/ref-corpus-data`; WARP is within 2 on all 2,000 apps). A corpus is tied to the committed engine and packages; `bun tools/ref/measure.ts --apps 2000 --write artifacts/ref/<file>` on hardware D3D11 draws a new one. Add the Metal row to `tools/ref/caps.json` and `tools/ref/README.md`, and record the result in D-64.
2. M7 on the Mac: A/B against 89341b1 for stress, startup, paint and pictures, `bun run bench:mem-limit`, the file-reading marks, and the Yoga change (D-67).
3. Finish `plans/phase-2-report.md`. The owner accepts or rejects it, as a new decision.
4. The CPU reference renderer, R0 to R5 (D-64, `plans/cpu-reference-renderer-design.md`). R0 to R2 (scene file, boxes, glyphs) are done and reviewed; `ci/ref-r3` holds all of them on top of a038e4e, and R3 is being built there. Nothing of it is merged before the owner has accepted the Phase 2 report.
5. Phase 3 (text, editing, IME), design first, together with the launcher's step L1 (D-71, `plans/launcher.md`).

## Rules that are easy to miss

- **PC:** at most 8 logical cores for all our work together, 6 while the owner is using it (D-69). `SCX_JOBS` sets the number of processes.
- **Timing:** nothing else may run on the PC during a measurement, including other projects' work. `artifacts/bench/phase-2/m7/run.ps1` waits for a quiet PC and logs other programs that use the CPU.
- **A/B of two builds:** a release executable loads the Solid runtime from its own build folder. Do not rebuild either folder during a measurement.
- **Web:** rebuild wasm-release and run `web:build` before lint and E2E. Stale web builds cause false failures.
- **Merging:** fast-forward only, on the exact commit that is green in CI (D-70). Markdown-only commits start no CI (D-68).
- **Mac:** the checkout is `/Users/juan/Documents/solid-c-plus-plus`. Other projects share the machine, so heavy steps go through `~/.factory/bin/heavy-slot.sh`, one at a time and in the foreground. Honor `/tmp/quiet-mac.lock`. Gated runs use `--bench-clock warm`. The Mac sleeps with its lid closed.

## Kept branches and worktrees

- `ci/tall-box-edges`: the parked fix for very tall boxes (D-68).
- `ci/merge-three` (6af113e): the commit that the Mac checks in D-67 ran on.
- Worktree `scx-baseline-p1` (89341b1): the base build of M7.

## Open items

They are listed at the end of `plans/phase-2-report.md`. Small ones that are only here:

- `scx dev` exits with 143 on SIGINT, not 130. It is cosmetic; the host still exits.
- Tests leave `scx-*` folders in the temporary directory.
- Windows, from reading only: `Win32Window::wait_events` does not check for events that a window procedure queued between two waits, as the macOS version now does. No case is known where one is missed.
- One asan crash with no known cause (CI run 52855139185, first attempt, 2026-12-30, hosted Windows, WARP on D3D11, `damage.test.ts` `[hello-tap]`): inside Dawn's shader compiler, while `Renderer::copy_to_readback` made it compile its texture-to-buffer shader. The first 8 bytes of Tint's `ProgramBuilder`, an object on the main thread's stack, held 0x15b instead of a pointer. Our callbacks that take a stack pointer are all waited for, and the shader cache checks its sizes. The rerun passed, and so did 4,000 runs of the same script under asan on WARP on the PC. The log and the loop are in `artifacts/findings/asan-52855139185` (not committed). If it comes back, compare the overwritten address and value.
- `describe (id 1): host timed out after 10s` in a tear model run (`tools/tear/README.md`, row 25; twice on Windows CI, last in run 52843425510): the host started within 32 ms and was still importing the model 10 s later. Slow first reads are not the reason: the same import, first thing on a fresh runner, takes 0.1 s (run 52860425823), and 450 starts on the PC had no timeout. The cause is unknown. The next failure will say whether the host was reading its files or running them.
- `error: bun: The system cannot find the file specified. (os error 2)` from tear on Windows CI (run 52869990969, `model-plants`; a similar one in 52333116245): tear could not start `bun`, although it had just started it many times in the same run. The cause is unknown.
- `absolute-is-independent` failed once with "3 trials exceeded slow_case_ms (2000ms)" on hosted Windows (run 52869985540, first attempt); the rerun passed. The runner was probably slow. If it comes back, measure the cost of a case before touching the limit.
