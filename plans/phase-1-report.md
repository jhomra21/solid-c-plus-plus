# Phase 1 report: core engine and headless

Status: written 2026-12-16 after M5 merged. Phase 1 is not closed until the user accepts this report (a new decision in `docs/decisions.md`).

Scope and definitions: `plans/phase-1-design.md` and D-57. Performance rules: D-58. M5's damage, batching and benchmark decisions: D-59 and `plans/phase-1-m5-incremental-damage.md`. Machines: Windows (RTX 5070 Ti, D3D11) and a Mac (M3 Pro, Metal, macOS 27.2).

## Exit criteria

| # | Criterion | Result | Number | Source |
| --- | --- | --- | --- | --- |
| 1a | `hello --snap` byte-identical across 10 runs on one machine | Met | Windows: one hash per scene and scale. Mac: ten Metal snapshots per scene share one hash (M1, M2). | `tools/e2e/hello.test.ts` ("hello --snap is byte-identical across runs"); D-58 M1 and M2 notes |
| 1b | Within a 0.5% pixel difference across machines (a pixel differs when a channel is off by more than 2 levels, D-57) | Met | All 16 paint-lab goldens made on Windows pass on Metal with 0 pixels over the threshold (maximum channel difference 2); the four M3 goldens also 0; the 5,000-node golden passes with batching on and off. | `tools/e2e/goldens.test.ts`, `tools/e2e/golden.ts`, `paint-lab.test.ts`; D-58 M2 and M3 notes |
| 2 | `--tree` output stable and schema-validated | Met | The dump validates against its JSON Schema; repeated runs give the same dump; `bun run schema:check` catches stale generated files. | `hello.test.ts` (item b), `cards.test.ts` (item 2), `schema.test.ts` |
| 3 | A scripted tap flips the switch and the knob moves 16 points | Met | The label reads "Lights on", the switch fill changes and the knob x is +16 in the tree dump; a real posted click (Win32) and a real CGEvent click at 2x (Cocoa) do the same. | `hello-script.test.ts` (item 1); D-58 M4 note |
| 4 | A 5,000-node static tree paints in under 2 ms p95 (`work` without JS, forced redraw, release, windowed, both machines; D-57 P2), and `--bench-touch 64` under the same limit (D-59 Q2) | Met | `work` p95, warm clock: Windows static 1.066 ms, touch 64 1.119 ms (5 rounds; 0.742 and 0.813 ms in the release `bench.test.ts` run); Mac static 0.332 ms, touch 64 0.445 ms (5 rounds, load under 3). Quiet clock, reported with no limit: Mac static 2.101, touch 64 2.466 ms. | `tools/e2e/bench.test.ts`; D-59 results tables; `artifacts/bench/m5-incremental-damage/` |
| 5 | No leaks under ASan in the E2E suite (D-57: macOS ASan, UBSan and leak check; Windows MSVC ASan without leak check; C++-only executables) | Met | Windows `bun run test:asan` 274 pass, 0 fail. Mac 245 pass, 3 skip (Windows-only), 0 fail; leak check with `leaks --atExit` (LeakSanitizer is not supported by Apple's runtime): 0 leaks. CI runs both in the `asan` job. | `tools/build/asan.ts`, `.github/workflows/ci.yml`; D-59 Mac checks |
| P6 | Nothing from Phase 0 regresses; stress-daw `work` p95 within 10% | Met | Every E2E suite passes (Windows 580 pass, 3 skip, 0 fail; Mac 523 pass, 54 skip, 0 fail; WebAssembly in CI and in Helium). Solid twins equal their C++ twins; WASM tree dumps equal native. stress-daw `work` p95 on the Mac, warm: signals 0.371 ms, live 0.258 ms against M2's 1.75 and 1.38 ms; quiet 1.047 and 0.960 ms. | `rune-hello-solid.test.ts`, `hello-solid.test.ts`, `wasm.test.ts`, `stress-daw.test.ts`; D-59 |
| P7 | One script gives the same tree dump, ids included, on Windows and the Mac | Met | The scripted tap's tree hash is equal on Windows and on mac-debug, mac-release and mac-debug-jsc (scene on C744ABE9…, off AA8B7E33…). `-ffp-contract=off` keeps floating point the same. | `hello-script.test.ts`; D-58 M4 note |
| P8 | `examples/hello` is `rune-hello` on `scx::run`; `hello-window` and `hello-tree` removed | Met | Removed in M5; `examples/cards` replaces `hello-tree`. | `hello.test.ts`, `cards.test.ts` |

## What Phase 1 built

- **M1 (b506770):** `scx::run` and the headless flags (`--snap`, `--scene`, `--size`, `--scale`, `--at`, `--tree`, `--script`, `--trace`, `--list-scenes`), startup marks. First frame drawn before the first event poll (1cf790c): Mac small apps 108 to 78 ms.
- **M2 (769430a):** one instance format for fills, borders, radii, shadows and gradients; mapped upload; 16 goldens.
- **M3 (2fb3247):** rounded clips, translate and scale, clip-aware culling, hit-test. Paint-cost fix d9c8b91.
- **M4 (4fd3b10):** `Cx<State>`, the reconciler, one event path, a virtual clock, scripted input, pointer press and release on Win32 and Cocoa.
- **M5 (`ci/phase1-m5`, merged):** `--bench` and `perf.json`, the 5,000-node scene, adaptive run batching, incremental damage with a checking mode on in every C++ E2E suite, batch reuse and patching, `--bench-touch`, `--bench-move`, `--bench-cold`, the benchmark-only warm clock, sanitizer jobs on both OSes, shared golden tolerance, `examples/cards`.

## Findings worth keeping

- **Quiet Apple Silicon clocks.** On a quiet Mac the cores stay slow through a 1 to 3 ms frame burst: the same frame is 3 to 6 times faster with another core busy. Thread QoS and time-constraint scheduling had no effect, and interval workgroups are for audio only. The gate is measured at full clock; quiet numbers are reported (D-59). Shipped apps run at the quiet clock, so real frames on an idle Mac cost about 1 to 2.5 ms for this scene: well inside a 120 Hz frame (8.3 ms).
- **Batching is not free.** On stress-daw the batcher cost more than the draw calls it removed on the Mac; it now runs only when a frame has many short runs (D-59).
- **Damage was the hidden cost.** The full byte compare of about 8,400 items each frame was 58% of busy samples on the Mac; the incremental compare takes it to about 0.001 ms on a static frame.
- **Mac measurement needs a quiet machine.** Other agents' simulators, browsers and builds changed results by up to 4 times. Threads now coordinate quiet windows with `/tmp/quiet-mac.lock` and may close idle programs that keep the load high.

## Open items carried forward

- Reusing an unchanged subtree's paint (copy its instances from the last frame) is deferred; it is the next lever if the quiet-clock cost matters (D-59).
- `record` and `submit` p95 rose slightly when batch reuse landed (0.058 to 0.081 and 0.180 to 0.252 ms on Windows); cause not found.
- M2 sits about 6 to 7 MB above master over a bare Metal window; cause not found (memory 91 MB above bare Metal against the 150 MB limit).
- Not tested: Win32 resize and capture loss, Cocoa at 1x.
- PresentMon measurement needs a reboot of the Windows PC.
- Later phases, as the plan says: CPU first frame (D-41), the V8 watchdog, browsers other than Helium and the WebGL2 fallback, Intel integrated GPUs.
