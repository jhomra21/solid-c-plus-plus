# Handoff: where the work stopped (2026-12-18)

The owner is away for a few days. When they say "continue", start at "Next step" below. Read `AGENTS.md`, `docs/decisions.md` (D-61 in full, with the M1 to M6 result lines) and `plans/phase-2-design.md` section 5 "M7" first.

## State

- Phase 1 is closed (D-60). Phase 2 follows `plans/phase-2-design.md`, accepted as D-61.
- Phase 2 milestones M1 to M6 are merged on `master`:
  - M1, the decoder fuzz and limits.
  - M2, JS apps on `scx::run`.
  - M3, events to JS.
  - M4, tokens, primitives and the Solid hello.
  - M5, WASM parity.
  - M6, `scx dev` and `scx bundle`.
- Each milestone's numbers for Windows and the Mac are in its "Mx results" line under D-61.
- No work is in flight. No `ci/*` branch is open, and no delegated worker is running.

## Next step: M7, the performance check and the Phase 2 report

Follow `plans/phase-2-design.md` section 5 "M7". Every gated number is an interleaved A/B against a build of 89341b1 (the Phase 1 close) in a second build directory, on both machines. The rows:

- stress-daw, both variants: `work` p50, p95 and p99, JS time p95, JS entries per idle frame (must be 0), and allocations per frame flat.
- `bun run bench:startup` for the two small apps: under 150 ms, with the difference from 89341b1.
- Memory: the Windows private working set under the stress scene, and `bun run bench:mem-limit` on the Mac.
- The 10,000-op decoder batch, median of 50.
- `tools/e2e/bench.test.ts` on release builds: static, and `--bench-touch 64`, each under 2 ms `work` p95.

Then write `plans/phase-2-report.md` in the format of `plans/phase-1-report.md`: every exit criterion with its number and its source. Correct the plan's old text (snapshot tool, D3D12, SwiftShader). The owner accepts or rejects the report. Artifacts go in `artifacts/bench/phase-2/m7/` and are not committed.

How earlier milestones were run, which worked:

1. A worker on Windows in a worktree pushes a `ci/phase2-m7` branch and follows CI.
2. The parent verifies on Windows. Rebuild wasm-release and run `web:build` before `bun run lint` and the E2E suite; stale wasm builds cause false failures.
3. A worker on the Mac verifies and measures.
4. The parent squash-merges, fills in the Mac line under D-61, runs the full lint, and pushes.

## Mac rules

- **Machine:** the Mac checkout is at `/Users/juan/Documents/solid-c-plus-plus`.
- **Quiet lock:** the Mac is shared with other agent threads (a DAW performance thread and a MACROS thread). Honor `/tmp/quiet-mac.lock`, and pause when asked.
- **Timed runs:** wait for the 1-minute load to drop below 3, and record it. Gated runs use `--bench-clock warm`.
- **Closing programs:** close only idle programs that keep the load high. Never close another thread's running job.
- **Workers:** run everything in the foreground; background jobs lose their wake-ups. Use `caffeinate -dims` for long unattended runs, since an idle display stalls windowed tests.

## Open items

- **Flaky macOS CI timers:** `tools/e2e/timers.test.ts` rows `[timer-wakes-loop]` and `[idle-no-js]` failed on GitHub's macOS runner three times during M6, then passed. They pass every time on the local Mac. The cause is unknown; it looks specific to the runner.
- **Ctrl+C exit code:** `scx dev` exits with 143 on SIGINT, not 130. It is cosmetic; the host still exits.
- **PresentMon:** works again on the Windows PC (checked 2026-12-29, after the restart of 2026-12-21).
- **Deferred:** the items deferred from D-60 are listed in its "Carried forward" line.
