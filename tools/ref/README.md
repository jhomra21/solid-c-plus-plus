# tools/ref: the picture cap (D-64, tear T5)

A picture from one adapter, backend or machine may differ from another's by at most a per-channel cap, with no pixel over it. This folder holds the three shared pieces (the adapter key, the cap comparison, `caps.json`) and the measurement behind the caps. The CPU reference renderer (D-64, later) reuses them; it is not built.

## State (2026-12-28): the goldens use the cap

No pixel of a checked-in golden may be further off than the cap of the adapter that drew the picture (`tools/e2e/golden.ts`): 0 on the RTX, 2 on WARP, and the ceiling 2 on an adapter with no row, which the run says. D-57's share of 0.5% is gone. It covers `goldens.test.ts`, `paint-lab.test.ts` and, under Chromium's row, `wasm.test.ts`'s script pictures against native. Two runs on one machine stay byte-exact.

The owner switched with findings still open in the generated corpus on WARP. They are closed since (below), without a change of the cap.

## Ways this can fail

Written before the code (D-18). "goldens" is `tools/e2e/goldens.test.ts`. Rows marked "switch" bind the golden check.

| # | How it can go wrong | Check |
| --- | --- | --- |
| 1 | The adapter key is wrong, so another adapter's cap is used. [key-read] | goldens `[adapter-key]`: the key is read from a run's own adapter line and the shader cache's `key.txt` (backend, vendor and device id); a missing line or `key.txt` is an error, never a default. |
| 2 | A fallback to WARP is reported as hardware (hosted Windows says `integrated`). [warp-is-software] | goldens `[adapter-key]`: vendor 0x1414, device 0x8c is `software` whatever the line says. `measure.ts` fails when the adapter is not the one asked for. |
| 3 | An adapter with no row passes without anyone knowing. [no-row-said] | goldens `[caps-file]`: the lookup says the ceiling stands in; `measure.ts --goldens` prints it. Switch: the golden check prints it (goldens `[no-row-said]`). |
| 4 | A cap above 2 gets into the file. [ceiling] | goldens `[caps-file]`: loading `caps.json` fails on any cap above 2. |
| 5 | The rule is an average or a share. [zero-over] | goldens `[cap-compare]`: one pixel one level over the cap is counted; a delta equal to the cap on every pixel is not. |
| 6 | Two pictures of different sizes are compared over their common part. [sizes] | goldens `[cap-compare]`: different sizes are refused. |
| 7 | The rule is too loose to see a real bug. [real-bug] | goldens `[cap-compare]`: the `translate-half-pixel` plant and one altered pixel are over the cap. D-57's share passed both (0.104% of the pixels for the plant). Switch: both fail `expectGolden` (goldens `[real-bug]`). |
| 8 | A failure does not say how bad it is. [delta-said] | `measure.ts` names the picture, both pixel values, the worst delta and the count. Switch: the golden check's message has the picture, adapter, cap, worst delta, position and count (goldens `[delta-said]`). |
| 9 | The shared comparison changes what the tear rules do. [tear-same] | `test:props:pictures` and `test:tear:plant`; `compare` in `shots.ts` keeps cap 0 and `compareMoved` keeps `MOVED_CAP` 2. |
| 10 | An update of goldens hides a change. [update-said] | `expectGolden` prints the delta of every golden it rewrites. The PNG diff is still reviewed in git. Switch: no golden is written from a software adapter (goldens `[update-said]`). |
| 11 | An empty or truncated corpus file passes. [file-whole] | goldens `[corpus-file]`: the reader refuses zero apps, a cut file, a changed byte and a picture of the wrong length. |
| 12 | Corpus files of different generators or commits are compared. [same-corpus] | `measure.ts --against`: the drawing sources' hash and each app's spec hash must be equal; uncommitted drawing sources are refused. goldens `[corpus-file]`. |
| 13 | The corpus is blank or one adapter draws part of it. [all-drawn] | `measure.ts`: every child's adapter must equal the first; the share of blank pictures is printed and must be under half. |
| 14 | A difference over 2 is lost among 2,000 apps. [findings-kept] | `measure.ts --against` writes the app's spec, both pictures and the pixel for each, and exits 1. |
| 15 | The golden check reads the adapter key from another run: a shared or default shader cache, or an old `key.txt`. [own-run] | Switch: each golden run gets a new cache directory of its own, with the cache on. goldens `[golden-run]`: the key is read with `SCX_CACHE_DIR` and `SCX_SHADER_CACHE` of the caller overridden. |
| 16 | Two runs race on one `key.txt` and one reads the other's, or a half-written one. [no-race] | Switch: no two golden runs share a directory. goldens `[golden-run]`: two runs at once each read their own adapter. |
| 17 | The hardware scenario falls back to WARP (hosted Windows), and gets the hardware cap or writes goldens. [fallback-cap] | Switch: the cap and the refusal follow the run's key, never the scenario's name. goldens `[golden-run]` on the WARP run; `[update-said]`. |
| 18 | An executable prints no adapter line, and its picture passes under a default cap. [no-line] | Switch: the check fails. goldens `[golden-run]`: a run that draws nothing is an error. |
| 19 | A picture left by an earlier run is compared, because this run wrote none. [stale-picture] | Switch: the file is removed before the run. goldens `[golden-run]`: it is gone after a run that writes none. |
| 20 | The WASM comparison takes the native run's cap, or a default, for the browser's picture. [browser-cap] | Switch: `wasm.test.ts` `[png-parity]` builds the key from the page's own adapter report; a page that reports no device is an error, and a vendor with no row is said. The native side is drawn on the hardware adapter, the one the browser's row was measured against, whatever `SCX_GPU_ADAPTER` says. |

## Measuring

```sh
bun run configure && bun run build
bun tools/ref/measure.ts --apps 2000 --write artifacts/ref/corpus-d3d11.scxc   # the baseline: Windows, hardware D3D11
bun tools/ref/measure.ts --goldens --against artifacts/ref/corpus-d3d11.scxc    # this machine against it
bun tools/ref/measure.ts --backend d3d12 --warp --goldens --against artifacts/ref/corpus-d3d11.scxc
```

The corpus is the tear pixel rules' apps (half edited apps, half paint apps) at seed 1, each drawn after all its edits, at scale 1, 1.5 and 2 in turn, on a 320 by 200 viewport. 2,000 apps make a 1.26 MB file and take 2 to 4 minutes with 8 processes on the PC. The file is only compared by a checkout with the same committed `engine`, `packages`, `schema`, `assets`, `deps.lock.json`, `tools/tear/app` and `tools/tear/gen`.

## Results (2026-12-27, RTX 5070 Ti, driver 32.0.16.2101, WARP 10.0.26100.9818)

Pixels at a delta of 0, 1, 2 and more. Goldens are against the checked-in pictures; the corpus is against hardware D3D11.

| Adapter | Goldens (35) | Corpus (2,000 apps) |
| --- | --- | --- |
| D3D11 hardware | worst 0: 6441760, 0, 0, 0 | worst 0 (second run): 309232000, 0, 0, 0 |
| D3D12 hardware | worst 0: 6441760, 0, 0, 0 | worst 0: 309232000, 0, 0, 0 |
| D3D11 WARP | worst 2: 6299031, 142728, 1, 0 | worst 4: 308034777, 1190292, 6408, 523 |
| D3D12 WARP | worst 2: 6299031, 142728, 1, 0 | worst 4: 308034777, 1190292, 6408, 523 |
| Hosted Windows WARP (CI 52192245745, pictures) | worst 2: 6299031, 142728, 1, 0 | not measured |
| Hosted macOS Metal (CI 52191891328, pictures) | worst 2: 6242241, 199389, 130, 0 | not measured |

Chromium's WebGPU (`webgpu/unknown/0x10de`) against native D3D11 on the eight script snaps of `wasm.test.ts`: worst 0 (1088000, 0, 0, 0).

Metal has no row in `caps.json` yet: the run above did not record the vendor id, so it uses the ceiling. `measure.ts --goldens` on a Mac prints the key.

Not measured: the M3 Pro, the hosted runners' corpus, and Chromium on the corpus.

## Findings: three apps over 2 on WARP (closed on 2026-12-30)

All three came from the box shader's interpolated offset from the center. It now takes the offset from the pixel's own position (`engine/gpu/README.md`, row 16). With that, hardware D3D11 against D3D11 WARP on the 2,000 apps: worst 2, pixels at 0, 1, 2 and more 308190406, 1038675, 2919, 0. On hardware D3D11, 287 of the 2,000 pictures changed, by at most 4 levels. What follows is what was found before.

Each is one row of pixels on a horizontal edge at a fractional position. No box is in another place and no glyph reads another texel. The same three show on D3D11 and D3D12.

| App (seed 1) | Scale | Pixel | Hardware | WARP | Delta, pixels over |
| --- | --- | --- | --- | --- | --- |
| 1855 | 1.5 | (3, 50) | 115, 128, 130 | 111, 128, 130 | 4, 478 |
| 1792 | 1.5 | (51, 278) | 139, 168, 95 | 139, 171, 96 | 3, 3 |
| 1905 | 1 | (0, 46) | 186, 146, 40 | 185, 148, 43 | 3, 42 |

- **1855: a very tall box.** A `heightPercent: 1000` inside another gives a white box about 300,000 device pixels tall. The shader computes the edge distance from the box's centre in 32-bit floats (`engine/gpu/src/shaders.cc`, `rounded_distance` on the offset from the centre), so near 150,000 the step is 1/64 pixel. A white edge at coverage 0.5908 over the clear colour is 158, 158, 159 by arithmetic. WARP draws 158, 159, 159; the RTX draws 162, 162, 163. With the same edge and a height of 100, 2,000, 20,000, 100,000 and 300,000 the RTX reads 157, 157, 158, 160, 162. So the hardware adapter is the one that is wrong, by 4 levels, and it is the baseline. Long scroll content would hit this.
- **1792 and 1905: several antialiased edges on one row.** Three or four boxes end on the same fractional row, and each blend rounds to 8 bits. With 1 to 4 boxes at coverage 0.046, arithmetic with rounding after each blend gives 27,20,21; 28,26,23; 28,32,30; 36,38,30. The RTX gives the same but one green level at four boxes; WARP is off by 1, 1, 2 and 3 in one channel. The difference grows with the number of edges. Why WARP rounds each step differently (coverage or blend precision) is not established.

Replay: `bun tools/ref/measure.ts --warp --against artifacts/ref/corpus-d3d11.scxc` writes each app's spec and both pictures to `artifacts/ref/findings/d3d11-warp/app-<n>/`.
