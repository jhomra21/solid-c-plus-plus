# Phase 2 report: JS bridge, Solid packages, WASM

Status: DRAFT, 2026-12-30. The Windows and browser numbers are final for 1c8a89f. Rows marked "Mac pending" wait for the milestone run on the Mac. Phase 2 is not closed until the owner accepts this report (a new decision in `docs/decisions.md`).

Scope and definitions: `plans/phase-2-design.md` and D-61. Testing: D-62, D-63 and D-65. Pictures: D-64. Layout: D-67. Machines: Windows (Ryzen 9 9900X, RTX 5070 Ti, D3D11) and a Mac (M3 Pro, Metal).

"Base" is 89341b1, the end of Phase 1. "New" is 1c8a89f. Both are release builds, run in turn in the same session. A number from another session is never compared with these.

## Exit criteria

| # | Criterion | Result | Number | Source |
| --- | --- | --- | --- | --- |
| 1 | The same `hello.tsx` bundle gives the same tree dump on V8 and WebAssembly, and the same pictures | Met | Tree dumps equal, ids included, at the first frame, after one tap and after two. 0 pixels differ at 1x and 2x, on Windows and on the Mac (M5). Repeated on 1c8a89f on Windows: 60 pass, 0 fail. | `tools/e2e/wasm.test.ts`; D-61 M5 |
| 2 | WebAssembly payload under 3 MB compressed (brotli total without fonts, P5) | Met | hello page 731,065 bytes, stress-daw page 732,131 bytes. Fonts on their own line: 160,952 and 318,469 bytes. | `[payload]` in `wasm.test.ts` |
| 3 | Phase 0 performance numbers still hold (P6) | Met on Windows; Mac pending | The next table. | `artifacts/bench/phase-2/m7/` |
| 4 | A million random batches never crash the decoder | Met | 1,000,000 batches with seed 1 on Windows, 2026-12-30: 34.3 s on the native release build, 33.8 s in WebAssembly, no crash. The native debug build passes too. All three give final hash `981d9deb3af2f979`, the hash Windows and the Mac gave in M1. The M1 run is the Mac's evidence; it was not repeated there. | `tools/e2e/fuzz.test.ts` with `SCX_FUZZ_BATCHES=1000000`; D-61 M1 |

## Criterion 3 on Windows

Stress: 10 rounds of each meter variant. Paint: 5 rounds. Startup: 3 rounds of 20 launches. Memory: 3 rounds. The values are medians over the rounds.

| Number | Limit | Base | New | Result |
| --- | --- | --- | --- | --- |
| stress-daw `work` p50 / p95, signals | p95 within 10% of base | 0.517 / 0.741 ms | 0.514 / 0.752 ms | Met (+1.5%) |
| stress-daw `work` p50 / p95, live | p95 within 10% of base | 0.418 / 0.609 ms | 0.422 / 0.608 ms | Met |
| JS time per frame p50 / p95, signals | reported | 0.074 / 0.114 ms | 0.062 / 0.112 ms | Lower |
| JS entries per idle frame, live | 0 | 0 | 0 | Met |
| Allocations per frame, signals / live | flat | 192 / 50 | 194 / 50 | Flat within a run; 2 more per frame with signals |
| 10,000-op batch, signals / live | 1.5 ms | 1.257 / 1.149 ms | 1.187 / 1.085 ms | Met |
| 5,000-node static paint, `work` p95 | 2 ms | 1.022 ms | 1.013 ms | Met |
| The same with `--bench-touch 64` | 2 ms | 1.132 ms | 1.080 ms | Met |
| Startup of hello, median | 150 ms | 140.4 ms | 140.4 ms | Met |
| Startup of cards, median | 150 ms | 140.0 ms | 141.9 ms | Met (+1.9 ms) |
| Private memory, stress scene, live | 150 MB | 94.3 MB | 97.2 MB | Met (+2.9 MB) |
| Private memory, hello | 150 MB | 20.7 MB | 20.6 MB | Met |
| Browser `work` p95 in Helium, signals / live | 8.3 ms | not measured | 0.50 / 0.40 ms | Met |

- **Names:** M4 renamed the two small apps. Base `rune-hello-solid` is compared with new `hello-solid`, and base `hello-solid` with new `cards-solid`.
- **Memory with signals** is outside this run, which measures live meters. It was measured when the style record changed: 115.5 MB on the base and 118.0 MB on 1c8a89f.
- **Two runs:** the first full run had other programs working on the PC, so its stress, paint and startup numbers were set aside (`full-1c8a89f-loaded`) and measured again on a quiet PC (`full`). The memory rows are from the first run: private memory does not depend on CPU load, and its rounds agree within 2.1 MB on the base and 0.4 MB on the new build.

## Criterion 3 on the Mac

Mac pending: A/B against 89341b1 for stress, startup, paint and pictures, `bun run bench:mem-limit`, the file-reading marks, and the Yoga change.

## What Phase 2 built

- **M1 (3b2945b):** `scx-ops-fuzz` and the limit on pending chunks.
- **M2 (6212ea1):** JS apps on `scx::run`, `scx-app`, timers, `performance.now`, the array-buffer cap and the watchdog for `--dev`.
- **M3 (9a9713c):** events to JS, `measure` and `hitTest`, prop checks at the app's own line, one report for a refused batch.
- **M4 (34c90f2):** `@scx/tokens`, `@scx/primitives`, 18 shorthands generated for C++ and TypeScript, the Solid hello.
- **M5 (884c38b):** one script machine for native and WebAssembly, pointer input in the browser, a virtual clock on the page.
- **M6 (b679784):** `scx dev` and `scx bundle`, reload on save into the same window.
- **Tear T0 to T5 (c7cde3b to 1c8a89f):** generated apps, edits, input, timers and reloads, checked by rules that must hold for every app. Every rule is shown to catch a planted bug.
- **Yoga patch (f413355, a255ae0):** an edited layout equals a fresh one, also with text that wraps (D-67).
- **macOS wake fix (fd20c74):** an event that AppKit delivers while the loop sleeps ends the sleep. Before, the redraw of a restored or uncovered window waited for the next unrelated event.
- **Faster checks (D-68 to D-70):** lint and E2E run in parallel within a core limit, and `lint:changed` checks what changed.

## Findings worth keeping

- **Two planned speedups did not pay.** The V8 snapshot was dropped before this phase (D-56). The V8 fast path for reads was 1.4 to 1.7 times faster, under the required 2, and was removed (D-61 M3).
- **Generated tests found real bugs that the fixtures had missed:** a refused style that had already written an op, a removed node still counted in its parent's size, and a dropped batch that left its flushed chunks for the next commit.
- **Yoga's own cache gave edited trees other positions than fresh ones.** The patch costs up to 12% on a first layout and does not change the frame times of the stress scenes (D-67).
- **A release executable loads the Solid runtime from its build folder,** not from beside the bundle. An A/B whose build folder is rebuilt halfway compares the wrong scripts. `ab-stress.ts` now stops when that happens.
- **The per-node style record was most of the memory growth.** With its first version the stress scene used about 14 MB more than the base; with one flat array per node it uses about 3 MB more.

## Open items carried forward

- The fuzzer for layout ended twice with an access violation on this PC during very long runs, never again and never on hosted machines. The cause is unknown (D-67).
- Tall boxes: the edge of a box that reaches more than 4,096 px off the window can be a few levels off. The fix is parked because it slows paint by about 3% (D-68). It returns before the DAW needs long scrolled content.
- Two generated apps with several antialiased edges on one row differ by 3 levels on WARP (D-64).
- Hosted macOS jobs often get no runner, so each milestone is checked on the owner's Mac (D-65).
- Three CI failures without a known cause, once each: a lint-rules hook over its 5 s limit, a 10 s `describe` timeout, and "failed to spawn bun".
- From Phase 1 and still open: reuse of an unchanged subtree's paint, the small rise of `record` and `submit` p95, 6 to 7 MB more on Metal, Win32 resize and capture loss, Cocoa at 1x.
- Later phases: other browsers and the WebGL2 fallback, Intel integrated GPUs, V8 inspector, a CPU first frame.
- Next after this phase: the CPU reference renderer (D-64), then Phase 3 together with the launcher's first step (D-71).
