# tools/ref: the picture cap (D-64, tear T5)

A picture from one adapter, backend or machine may differ from another's by at most a per-channel cap, with no pixel over it. This folder holds the three shared pieces (the adapter key, the cap comparison, `caps.json`) and the measurement behind the caps. The CPU reference renderer (D-64) reuses them. Of the renderer, the input (milestone R0: the scene file and its reader, `scene.ts`), boxes (R1) and glyphs (R2) are built, and the measurement against it (R3) is done for the Windows adapters and the M3 Pro. The tear rule (R4) runs on every commit (see "The tear rule"). See "The scene file", "The reference renderer" and "The corpus against the reference" below.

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
| D3D11 WARP | worst 2: 6299031, 142728, 1, 0 | worst 2: 308190406, 1038675, 2919, 0 (2026-12-30) |
| D3D12 WARP | worst 2: 6299031, 142728, 1, 0 | worst 2: 308190406, 1038675, 2919, 0 (2026-12-30) |
| Hosted Windows WARP (CI 52192245745, pictures) | worst 2: 6299031, 142728, 1, 0 | not measured |
| Hosted macOS Metal (CI 52191891328, pictures) | worst 2: 6242241, 199389, 130, 0 | not measured |
| M3 Pro Metal (2026-12-31) | worst 2: 6242241, 199383, 136, 0 | worst 4: 307715302, 1503043, 13411, 244 |

Chromium's WebGPU (`webgpu/unknown/0x10de`) against native D3D11 on the eight script snaps of `wasm.test.ts`: worst 0 (1088000, 0, 0, 0).

The M3 Pro has a row in `caps.json` (`metal/integrated/0x106b`, cap 2). The hosted macOS run did not record its vendor id, so whether it has the same key is not known.

Not measured: the hosted runners' corpus, and Chromium on the corpus.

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

## The scene file

`{"step":"snap","scene":PATH}` of `--drive` (engine/scx/README.md) writes the frame it has just drawn: the instances in tree order (the renderer may get them regrouped by the batcher) and the CPU glyph atlas. `readScene(bytes)` in `scene.ts` reads it. Little-endian, one file:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | magic `SCXS` |
| 4 | 4 | version, u32, 1 |
| 8 | 4 | viewport width in device pixels, u32 |
| 12 | 4 | viewport height, u32 |
| 16 | 12 | clear color r, g, b, three f32 in 0 to 1 |
| 28 | 4 | device scale, f32 |
| 32 | 4 | box instance stride, u32 (96) |
| 36 | 4 | glyph instance stride, u32 (64) |
| 40 | 4 | box count, u32 |
| 44 | 4 | glyph count, u32 |
| 48 | 4 | run count, u32 |
| 52 | 4 | atlas side in pixels, u32 |
| 56 | 8 | atlas version, u64 |
| 64 | boxes × 96 | `PaintInstance` bytes, the layout of `schema/instance.json` |
| then | glyphs × 64 | `GlyphInstance` bytes |
| then | runs × 12 | per draw run: kind (0 boxes, 1 glyphs), first, count, three u32 |
| then | side² | the atlas, one byte of coverage per pixel, row by row from the top |

A hello frame at 800 by 600 with the 512 atlas is 263,108 bytes. The reader refuses a wrong magic, version or stride, a length that does not match the counts, runs that do not draw every instance once in list order, a flag bit the schema does not name, and a schema with a kind, field, type or flag it has no rule for.

## The reference renderer (R1 and R2)

`render(scene, blend)` in `render.ts` gives what every pixel of a scene's picture must be, from the draw instances and the atlas alone: `distance.ts` (design section 3.2), `box.ts` (3.3, 3.4, 3.6), `glyph.ts` (3.5, 3.6) and `render.ts` (3.1, 3.8, and the safe pixels of section 6). Boxes and glyphs are drawn in the scene's draw order. It is written from the design, never from the shader (`independence.test.ts`; the measuring files are on its exempt list). A finding is never a pass.

`blend` is how the adapter blends into an 8-bit picture (section 3.8, D-64). `exact`, the default, keeps the premultiplied source as it is. `rounded` first rounds each of its four channels to a byte, and the rounded alpha gives `1 - a`; a pixel is then also unsafe when a channel of the unrounded source is within a quarter level of a tie. `caps.json` records the way of each measured adapter under `reference.blend`, with what the other way gave in `otherBlend`, and the loader refuses an entry whose own way did worse. An adapter without a record is compared with `exact`, and the run says so.

```sh
bun test tools/ref
bun test tools/e2e/reference.test.ts                                              # rows R13 and R14 end to end
bun tools/ref/measure.ts [--backend d3d11|d3d12] [--warp] --scenes paint-lab|hello|cards|all
```

The last command draws every scene of the set's app (`scx-paint-lab`, `scx-hello`, `scx-cards`; `cards` has no named scene and is drawn as it starts) at scale 1, 1.5 and 2, compares each with the reference at the ceiling of 2 and exits 1 for a pixel over it or a finding, keeping the scene file and both pictures under `artifacts/ref/findings/`. It also fails when no pixel of the run is a glyph's.

`reference.test.ts` drives `fixtures/reference/atlas.tsx`, a line that stays and a line whose letters all change, twice: with the default atlas, and with `--atlas-side 112`, which holds the first line with either value of the second but not both values, so the atlas is reset while the second frame is painted. The pictures, scene files and reports stay under `artifacts/e2e/reference/`. The reference reads the same uv as the GPU, so a stale uv would leave both wrong and equal; the case compares every glyph's texels with the same frame of the run whose atlas never filled. No C++ hook was needed: `--atlas-side` exists (D-46).

Where the design left a choice:

- Findings, and the instance is not drawn: a value that is read and is not finite; a box without size (paint emits none); a negative radius, clip size or clip radius. For a glyph also: a corner off whole pixels, a size of 0 or less, a size that is not the uv's extent in texels, texels outside the atlas, and the shadow or gradient flag (paint sets neither on a glyph). A clip of zero size is evaluated as written. Opacity, blur and border width outside paint's range are evaluated as written, and the source is limited to 0 to 1.
- A pixel center on a quad edge cannot have half a level at stake while opacity is at most 1: a shadow's coverage there is at most 0.00135, 0.34 levels. So the edge-tie finding fires only for an opacity above 1.
- A pixel is safe only if the clear color is also a quarter level from a rounding boundary. A shadow's coverage counts as exactly 0 or 1 where `erf` is 1 to double precision.
- A glyph's first texel and extent are `uv` times the atlas side, rounded to whole numbers (section 3.5). A uv that is not near a whole texel is not a finding of its own: it rounds as the design says.
- A glyph with no clip flag has no clip fields read, so a value in them that is not finite is no finding.
- "50% red over white is 255, 128, 128" holds for opacity 0.5 with `exact`, where green is a tie at 127.5; `rounded` gives 255, 127, 127 there. A fill alpha byte of 128 gives 255, 127, 127 both ways.

### The shadow model's own error (row R22)

Against the Gaussian blur of the box, at a corner of a box far larger than the blur (`shadow.test.ts`). The largest error anywhere is at the corner point itself, where the model says 0.5 and the blur is 0.25.

| Sigma | Anywhere | At pixel centers, corner on a whole pixel |
| --- | --- | --- |
| 2 | 0.250000 (63.75 levels) | 0.240257 (61.27 levels) |
| 8 | 0.250000 (63.75 levels) | 0.249379 (63.59 levels) |
| 32 | 0.250000 (63.75 levels) | 0.249961 (63.74 levels) |

A box much smaller than the blur is further off: the model tends to 0.5 at its center and the blur to 0.

### The scenes against the reference (2026-12-31, RTX 5070 Ti, driver 32.0.16.2101, WARP 10.0.26100.9818, M3 Pro on macOS 27.2)

51 pictures: the 14 paint-lab scenes, hello's two and cards, each at three scales. Scale is in device pixels, so the 1.5 scale has fractional edges. Each adapter is compared with the way recorded for it.

| Adapter | Way | Worst | Pixels at 0, 1, 2, more | Over 2 | Safe pixels that differ (of 9,637,312) |
| --- | --- | --- | --- | --- | --- |
| D3D11 and D3D12 hardware | rounded | 2 | 10428131, 151065, 4, 0 | 0 | 0 |
| D3D11 and D3D12 WARP | rounded | 2 | 10528765, 50431, 4, 0 | 0 | 0 |
| M3 Pro Metal | exact | 2 | 10467162, 112038, 0, 0 | 0 | 0 |

The other way on the same pictures also has no pixel over 2 and no safe pixel that differs, on each of these. Of the 42,497 pixels that a glyph changed last:

| Adapter | Pixels at 0, 1, 2, more |
| --- | --- |
| D3D11 and D3D12 hardware | 42164, 333, 0, 0 |
| D3D11 and D3D12 WARP | 40724, 1773, 0, 0 |

The reference takes 8 to 304 ms a picture on the PC.

A glyph pixel worked by hand (hello `off` at 1x, pixel (161, 80), over (18, 19, 20), two neighboring glyphs of color (239, 240, 242) with atlas bytes 8 and 40). `exact`: the first gives 25, 26, 27 and the second 59, 60, 61. `rounded`: 24, 26, 27 and then 57, 60, 61. The RTX draws 57, 59, 61. The pixel is not safe.

**Gradient finding (closed).** In R2 the RTX drew a hard gradient stop through a column of pixel centers in two colors (`gradient` at 1.5x, box `hard`: 52 safe pixels, 246 levels). The box shader interpolated a pixel's offset from the box's center, and a GPU's interpolation is not exact. It now takes the offset from the pixel's own position (`engine/gpu/README.md`, row 16). The tables above are measured after that change.

Each instance kind alone (design section 6) is covered by scenes that already exist, so none was added:

| Kind | Scene |
| --- | --- |
| plain box, rounded and ringed | `radius` |
| border | `border` |
| gradient | `gradient` |
| shadow | `shadow` |
| glyph | hello `off` and `on` (with plain boxes) |
| clipped box | `clip`, `clip-nested` |
| clipped glyph | `clip`, `clip-transform` |
| gradient with a border | only in `combined` |

No scene clips a border, a gradient or a shadow; the generated apps do. The generated apps have no gradient with a border.

## The corpus against the reference (R3)

```sh
bun tools/ref/measure.ts [--backend d3d12] [--warp] --apps 2000 --reference --jobs 6
```

Each of the 2,000 apps is drawn by one child, which writes the picture and the scene file of the same frame. The reference blends the way recorded for the adapter, and the run prints which way it used and whether it is recorded. A pixel over 2, a safe pixel that differs or a finding of the reference fails the run and keeps the app's spec, scene file and both pictures under `artifacts/ref/findings/<backend>-<hardware|warp>/reference-app-<n>/`. The run also judges the same pictures the other way and prints its totals, so a wrong record is visible on every run; they do not fail it. The totals by class and kind go to `artifacts/ref/measure/`. A run on the PC takes 3 to 7 minutes with 6 processes.

**No app fails on any of the four Windows adapters or on the M3 Pro** (2026-12-31). 309,232,000 pixels and 332 blank pictures. D3D11 and D3D12 give the same numbers on each Windows adapter.

| | RTX 5070 Ti | WARP | M3 Pro |
| --- | --- | --- | --- |
| Way | rounded | rounded | exact |
| All, pixels at 0, 1, 2, more | worst 2: 308162662, 1064348, 4990, 0 | worst 2: 309193350, 38304, 346, 0 | worst 2: 307738919, 1492680, 401, 0 |
| class single | worst 1: 20463622, 324090, 0, 0 | worst 1: 20787237, 475, 0, 0 | worst 1: 20143192, 648116, 0, 0 |
| class composite | worst 2: 37071852, 740258, 4990, 0 | worst 2: 37778925, 37829, 346, 0 | worst 2: 36968539, 844564, 401, 0 |
| class clear | worst 0: 250627188, 0, 0, 0 | worst 0: 250627188, 0, 0, 0 | worst 0: 250627188, 0, 0, 0 |
| Safe pixels, and how many differ | 299868338, 0 | 299868338, 0 | 300142319, 0 |
| Apps that fail | 0 | 0 | 0 |
| The other way: pixels over 2 | 247 | 248 | 245 |
| The other way: safe pixels that differ | 26372 | 27733 | 3 |
| The other way: apps that fail | 32 | 32 | 8 |

By kind, pixels at 0, 1, 2, more and the worst delta:

| Kind | RTX 5070 Ti | WARP |
| --- | --- | --- |
| plain | 2: 44817508, 848944, 2357, 0 | 2: 45645750, 22713, 346, 0 |
| plain clipped | 2: 9486311, 29972, 2633, 0 | 1: 9507598, 11318, 0, 0 |
| gradient | 1: 1425323, 123118, 0, 0 | 1: 1547556, 885, 0, 0 |
| gradient clipped | 1: 264962, 50372, 0, 0 | 1: 312454, 2880, 0, 0 |
| border | 0: 40511, 0, 0, 0 | 0: 40511, 0, 0, 0 |
| border clipped | 1: 44344, 54, 0, 0 | 0: 44398, 0, 0, 0 |
| shadow | 1: 762793, 9972, 0, 0 | 1: 772763, 2, 0, 0 |
| shadow clipped | 0: 255, 0, 0, 0 | 0: 255, 0, 0, 0 |
| glyph | 1: 523955, 1361, 0, 0 | 1: 524970, 346, 0, 0 |
| glyph clipped | 1: 169512, 555, 0, 0 | 1: 169907, 160, 0, 0 |

A class is `single` when exactly one instance changed the pixel, `composite` when two or more did, `clear` when none did. A kind is that of the last instance that changed the pixel. `caps.json` records the classes with the scenes added, under `reference`. No class measured over 2.

Fewer pixels are safe with `rounded` (299,868,338 against 300,142,319), because of the source margin.

Comparing Metal pictures directly with a Direct3D corpus still shows six apps 3 or 4 levels apart (291, 633, 1030, 1206, 1299, 1905), because the two blend differently and each is within 2 of its own reference.

### Finding A: two ways of blending (closed on 2026-12-31)

With the source kept exact, 32 apps failed on the RTX and 32 on WARP: 247 and 248 pixels over 2, and 26,372 and 27,733 safe pixels that differed. The M3 Pro failed none.

**Cause.** The RTX and WARP fit a blend whose source color and alpha are rounded to bytes first. The Direct3D 11.3 specification allows it (section 17.5: blending at a precision equal to or higher than the output format's). This is inferred from the pictures: with it every app matches. No driver documents what it does.

**Decision (owner, 2026-12-31, D-64).** One way per adapter, recorded in `caps.json`; the reference blends that way. The cap stays 2.

App 1299 at (0, 30), scale 1, not safe. Under three clipped edge draws of alpha 15.439/255 lies (208, 48, 48). Red:

| Draw | Source (float) | `exact` | `rounded`: source 13, 12, 3 with alpha 15 |
| --- | --- | --- | --- |
| 4 | 12.594 | 12.594 + 208 x 239.561/255 = 208 | 13 + 208 x 240/255 = 208.76, 209 |
| 5 | 11.625 | 11.625 + 208 x 0.93946 = 207.03, 207 | 12 + 209 x 240/255 = 208.71, 209 |
| 6 | 2.906 | 2.906 + 207 x 0.93946 = 197.37, 197 | 3 + 209 x 240/255 = 199.71, 200 |

`exact` gives 197 and `rounded` 200, which is what the RTX draws.

A safe pixel of the old failure, on a single draw: app 612 at (0, 2), source (170.857, 39.429, 39.429) with alpha 209.464 over (208, 48, 48). Red is 170.857 + 208 x 45.536/255 = 208 with `exact`, and 171 + 208 x 46/255 = 208.52, 209 with `rounded`. With `rounded` the pixel is not safe either, because 39.429 is near a tie.

### Finding B: a very tall box (parked)

With the recorded way, app 1855 passes within the cap. The engine's error on very tall boxes is still there. Its row 50 has boxes about 309,977 px tall whose top is at y = 50.818359375. The true coverage of the row is 0.181640625 (alpha 46.318), which the reference uses. With the box's center in a 32-bit float the coverage comes out 0.1875 (alpha 47.81). This is the limit of `engine/gpu/README.md` row 18, parked (D-68).

## The fixed scenes (row R18)

`fixed/scenes.br` (79,559 bytes, brotli) holds 50 scene files with the reference's `exact` picture of each as computed on the PC: the 14 paint-lab scenes, hello's two and cards at 1.5x, and the first 33 generated apps at seed 1, at 1x, 1.5x and 2x in turn. `fixed/hashes.txt` holds the SHA-256 of each scene file and of the reference's output (picture, safe mask, draws, owners, findings) with each way of blending, `exact` then `rounded`.

```sh
bun tools/ref/hashes.ts          # two hashes per scene, then the scenes that differ; no GPU, a few seconds
bun test tools/ref               # the same comparison as a test; the ubuntu CI job runs it
bun tools/ref/fixed-scenes.ts    # draws the set again and records it; only when the set is meant to change
```

The PC (win32 x64), the ubuntu CI job (linux x64) and the M3 Pro (darwin arm64, 9aa73b0, 2027-01-01) give the recorded hashes of both ways. A difference lists each scene and the way that differs. For `exact` it gives the number of pixels and the levels; no `rounded` picture is stored, so for that way it does not.

## Measuring on a Mac

```sh
bun install && bun run configure && bun run build
bun tools/ref/hashes.ts                                    # the reference against the PC's hashes
bun tools/ref/measure.ts --scenes all
bun tools/ref/measure.ts --apps 2000 --reference --jobs 6
```

The results land in `artifacts/ref/measure/default-hardware-all.json` and `default-hardware-reference.json`. A Metal row in `caps.json` takes its `reference` entry from the two added together.

M3 Pro, macOS 27.2 (build 26B123), 2026-12-31, way `exact`:

| Set | single | composite | clear | Safe pixels, and how many differ | The other way |
| --- | --- | --- | --- | --- | --- |
| 2,000 apps | 20143192, 648116, 0, 0 | 36968539, 844564, 401, 0 | 250627188, 0, 0, 0 | 300142319, 0 | 245 pixels over 2, 3 safe pixels that differ, 8 apps fail |
| 51 scenes | 4748907, 6756, 0, 0 | 958447, 105282, 0, 0 | 4759808, 0, 0, 0 | 9637312, 0 | 0 over 2, 0 differ |

The merged code (9aa73b0) gives the same totals there on 2027-01-01. `test:props:pictures` and the four per-commit plants of `test:tear:plant:ref` pass on it with the rule gating, and `release-clean` passes on both Mac release builds. The six plants that only the nightly run proves have not run on the M3 Pro: `tools/tear/run.ts` cannot start them without every other plant.

## The reference renderer: ways this can fail

Written before the code (D-18), from section 7 of `plans/cpu-reference-renderer-design.md` (rows R1 to R24) and, from R25, the further ways milestone R0 can fail. "Proven by" is the milestone of that file's section 10 whose test or step proves the row. The box renderer (distance, coverage, blending) is R1.

| # | How it goes wrong | Check | Proven by |
| --- | --- | --- | --- |
| R1 | The reference repeats the shader's bug because it was written from the shader. [written-apart] | An independence test on the imports and text of `tools/ref`; the formulas come from the design, not the shader; every formula has an analytic check with numbers worked by hand. | R1 |
| R2 | The reference is wrong on its own and the cap hides it. [analytic] | The analytic checks are exact or within 1e-3; the safe-pixel rule; the plants. | R1 |
| R3 | The scene file is not the frame that was drawn. [same-frame] | The `snap` step writes the scene from the frame it drew. `drive.test.ts`: two snaps with a change between them give two scene files that differ, each with the state of its own picture. | R0 |
| R4 | The reader decodes the bytes wrongly and both sides still agree (red and blue swapped in the reader and in a GPU bug). [layout-read] | Offsets come from `schema/instance.json`. An instance with a distinct value in every field comes back with each field right, and boxes and glyphs written by the C++ side do too. The strides in the header are checked. | R0 |
| R5 | The comparison passes because the picture is blank. [non-blank] | A floor on the share of cases with pixels other than the clear color and on pixels owned by an instance. | R4 |
| R6 | A pixel center lies on a quad edge and the two sides apply different tie rules. [edge-ties] | The reference reports such a pixel with half a level or more at stake as a finding; the count must be 0 on the corpus. | R1 |
| R7 | The generator never makes a state, so its formula is never compared. [coverage-ref] | Coverage shares that the run must reach. | R4 |
| R8 | The cap is set to whatever makes the run pass. [caps-measured] | Caps are measured maxima under the ceiling; `caps.json` changes only with the adapter, scenes and histogram; the plants must fail. | R4 |
| R9 | The comparison uses an average or a share. [zero-over] | One altered pixel in a copy of a passing picture fails at cap + 1 and passes at cap. | R4 |
| R10 | The reference refuses a scene (a finding) and the rule treats that as a pass. [findings-fail] | A finding fails the rule; a case feeds a non-finite rectangle. | R1 |
| R11 | A plant does not reach the shader, so the plant run proves nothing. [plant-in-shader] | The substitution must match exactly once or the process exits with an error; the plant run requires the rule's name in the failure. | R4 |
| R12 | A planted shader comes from the shader cache of the honest one, or the reverse. [cache-off] | Plant runs set `SCX_SHADER_CACHE=off`; an honest run after a plant run draws the honest picture. | R4 |
| R13 | The GPU atlas is checked against a CPU atlas read at another time. [atlas-now] | The atlas is written by the same step as the pixels, after the draw. Its version is in the file, and the step fails when it is not the one the renderer uploaded. | R0, R2 |
| R14 | A full atlas is reset during the frame and the scene holds stale uv. [atlas-reset] | A case with a tiny atlas forces a reset and must still match. | R2 |
| R15 | Batched and tree order differ for an honest reason and the rule blames the shader. [order-first] | The engine's own batch check runs first; its failure is reported as that. | R4 |
| R16 | The reference is too slow and its cases get cut. [time-ref] | Its time per case is printed and summed; a total over budget is reported, not cut. | R4 |
| R17 | The Mac or WARP differs by more than the cap for a reason nobody understands. [adapter-finding] | A finding with its scene saved, sent to the owner; the cap is not raised. | R3 |
| R18 | Floating point in the reference differs between Bun on Windows and on the Mac. [ref-same-everywhere] | 50 scene files are rendered on both; the outputs are byte-equal, or the differences are listed. | R3 |
| R19 | The safe-pixel rule marks pixels safe that are not. [safe-is-safe] | A margin of a quarter level; the measurement counts safe pixels that differ per adapter, which must be 0. | R3 |
| R20 | The scene step leaks into a release build's behavior or cost. [scene-on-demand] | Nothing is kept, copied or written unless a `snap` asks for `scene`. `drive.test.ts`: without it no file appears, and the picture hash equals that of a snap with it. | R0 |
| R21 | Clear color, viewport size or scale in the file is not what was used. [header-true] | The header's size equals the picture's; a case with a clear color that is not the default and scale 1.5. | R0 |
| R22 | The reference and the GPU agree and the model itself is wrong (the shadow is not a Gaussian at corners). [model-stated] | Not caught by the comparison, by design. The analytic checks state the model's own error as numbers here; the hand probes and Rune parity stay (D-65). | R1 |
| R23 | A new instance field or kind is added and the reference ignores it. [layout-version] | The reader fails on a kind, field, type or flag of `schema/instance.json` it has no rule for, and on a stride that is not the schema's. | R0 |
| R24 | The run has no native build or no adapter and reports a pass. [native-reported] | Counted and printed; the Windows and macOS jobs fail when the binary is missing. | R4 |
| R25 | The scene file is half written (a full disk, a killed process) and is read as a whole one. [scene-whole] | Written beside the path and renamed into place; the reader refuses a cut file, extra bytes and counts that do not fit the length. | R0 |
| R26 | A file left by an earlier run is read as this step's, because this step wrote none. [scene-stale] | The step removes the file at the path before it draws; a snap that fails leaves none. | R0 |
| R27 | The path cannot be written and the step reports a picture as if the scene were there. [scene-unwritable] | An error line that names the path, the run goes on, nothing is left beside the path. | R0 |
| R28 | A frame with no glyphs, or no boxes, or nothing at all, is refused or misread. [scene-empty] | Written with a count of 0 and read back. | R0 |
| R29 | The draw order in the file misses, repeats or overruns an instance. [scene-order] | The reader refuses runs that do not name every instance of each kind exactly once, in list order, as paint writes them. | R0 |
| R30 | An instance carries a flag bit the schema does not name, and the reference ignores it. [scene-flags] | The reader refuses it. | R0 |
| R31 | Only JS apps can write a scene, so the C++ hosts are never checked. [scene-gen] | `scx-gen --drive` writes one too. | R0 |
| R32 | The reader's cases never run in CI, because `test:e2e` runs only `tools/e2e`. [reader-runs] | The `ci` workflow runs `bun test tools/ref`. | R0 |
| R33 | An instance partly outside the viewport wraps into the next row or indexes before the picture; one wholly outside draws something. [off-view] | A box over two edges draws exactly its pixels in view; one wholly outside leaves the clear color. | R1 |
| R34 | A box without size is evaluated as written and draws half coverage on its line, though paint never emits one. [no-size] | A width or height of 0 or less, a negative radius and a clip of negative size are findings; a clip of zero size is evaluated as written. | R1 |
| R35 | A radius larger than the box is not limited, or one corner takes another's radius. [radius-large] | A radius of 500 on a 40 by 40 box is a circle; on a 40 by 20 box it is 10; four different radii each shape their own corner. | R1 |
| R36 | A border wider than half the box gives an inner box of negative size that draws outside or flips. [border-wide] | The whole shape is the border color. | R1 |
| R37 | Equal or reversed gradient stops divide by zero and give NaN, which a byte array stores as 0. [stops] | A hard step at the first stop, for both, the pixel on the stop included. | R1 |
| R38 | A blur of 0 or less divides by zero. [sigma-zero] | The hard edge of the box. | R1 |
| R39 | NaN or Infinity in a field: every comparison with NaN is false, so the instance silently draws nothing and the pictures may still agree. [non-finite] | Every field that is read is checked and is a finding; the gradient and clip bytes without their flag are not read and are none. | R1 |
| R40 | Rounding once at the end instead of after every instance, or rounding down. [per-draw] | Draws that each round back to the byte below never add up; a value of exactly half a level goes up. | R1 |
| R41 | The pixels touched are too few: a shadow's quad is not grown by three sigma and its tail is cut. [shadow-reach] | A pixel two sigma outside a shadow has the hand-worked byte. | R1 |
| R42 | `owner`, `drawsPerPixel` or `safe` are wrong, and a finding blames another instance. [who-drew] | Overlapping boxes: the last that changed the pixel owns it; an edge pixel and a tie are not safe. | R1 |
| R43 | The independence test passes vacuously: the shader file moved, a dynamic import is not seen, or a new file is not looked at. [independence-real] | The test requires lines to look for, reads every file but those on its explicit list, and takes `import()` and `require()` too. | R1 |
| R44 | The paint-lab measurement compares nothing and exits 0 (no scene listed, or all of them left out). [measured-some] | The run fails when it compared no scene, and says which it left out. | R1 |
| R45 | The measurement reads a picture or a scene left by an earlier run, or gets another adapter than asked. [measured-this] | A new directory per picture; the adapter is read from the run and must be the one asked for; the sizes of the two pictures must be equal. | R1 |
| R46 | A glyph reads another texel than its own: the far edge is off by one, a mirrored axis is read forwards, or x is mirrored for y. [glyph-texel] | A 3 by 2 synthetic glyph, unmirrored, mirrored in x, in y and in both, gives the stated bytes from the stated texels. | R2 |
| R47 | The tint is wrong: the color's alpha or the opacity is left out or applied twice, or red and blue are swapped. [glyph-tint] | A tinted glyph with a color alpha and an opacity has the hand-worked bytes over a color that is not black. | R2 |
| R48 | A glyph ignores its clip or the clip's radius. [glyph-clip] | A glyph under a rounded clip has the hand-worked bytes at a corner pixel and outside the clip. | R2 |
| R49 | The glyphs are drawn after all boxes, so a box over text does not cover it. [draw-order] | The same glyph and translucent box in both orders give two different hand-worked bytes. | R2 |
| R50 | A glyph partly outside the viewport wraps into the next row, reads from its own first texel instead of the one at that place, or draws outside. [glyph-off-view] | A glyph over the left and top edges draws the texels of its far side only; one wholly outside draws nothing. | R2 |
| R51 | A glyph paint never emits is drawn: a fractional corner, a size that is not the texel extent, no size, texels outside the atlas, a value that is not finite, a negative clip size or radius. [glyph-refused] | Each is a finding and the pixels keep the clear color. | R2 |
| R52 | A partly covered glyph pixel is called safe, or the wrong instance is named as its owner. [glyph-safe] | Safe only where the atlas byte is 0 or 255 and the rest of section 6 holds; a texel of 0 changes nothing and owns nothing. | R2 |
| R53 | An atlas side that is not a power of two gives a float32 uv whose product with the side is not whole, and rounding down reads the neighbor. [uv-whole] | A glyph in an atlas of side 86 reads the hand-worked texel. | R2 |
| R54 | A glyph carries the shadow or gradient flag, which the reference has no rule for on a glyph, and is drawn as if it did not. [glyph-flags] | It is a finding. | R2 |
| R55 | The case for row R13 passes without the atlas having changed, so a stale one would look the same. [atlas-changed] | The second snap's atlas has a higher version and other bytes, and the second scene rendered with the first atlas does not match the second picture. | R2 |
| R56 | The case for row R14 passes without the atlas having been reset. [reset-happened] | A new glyph takes the place in the atlas that another glyph had in the frame before, which only a reset allows. | R2 |
| R57 | A stale uv is in the scene, and the reference and the GPU agree on it, because both read the same instances. [stale-uv] | Every glyph's texels after the reset are the texels the same glyph has in a run whose atlas never filled. | R2 |
| R58 | A measured set compares no glyph (all culled, or none in the scenes) and reports a pass for text. [glyphs-measured] | The pixels owned by glyphs are counted and printed; a run with none fails. | R2 |
| R59 | An app with no named scenes lists none, and its set compares nothing. [sceneless-app] | It is drawn as it starts, under the name `default`. | R2 |
| R60 | The picture and the scene file of a generated app come from different frames or children. [one-frame] | One `snap` step of one child writes both; the sizes must be equal. | R3 |
| R61 | The corpus run compares fewer apps than asked, or none with anything on it, and passes. [all-compared] | An app that fails to draw ends the run with an error; the pictures compared must be the number asked for; half blank pictures, or no safe pixel at all, fails. | R3 |
| R62 | A pixel is counted in the wrong class or kind, counted twice or not at all, so a class's maximum is not its own. [split-right] | Each pixel goes into one class and one kind; a hand-made scene has the stated count in each; the counts add up to the pixels. | R3 |
| R63 | A pixel over 2, a safe pixel that differs, or a finding of the reference passes, or nothing is left to replay it. [fail-kept] | Each fails the run and keeps the app's spec, the scene file and both pictures. A picture with one altered pixel shows each. | R3 |
| R64 | A safe pixel one level off is only reported, so one level of error on every pixel of one instance kind passes the ceiling. [safe-gates] | A safe pixel that differs fails `--scenes` and `--apps --reference`. Shown once with a one-level error planted on every pixel of one kind. | R3 |
| R65 | A `reference` entry of `caps.json` is wrong: a class is missing, a cap is above 2 or is not the worst delta of its histogram, a class that measured over 2 has a cap at all, the date, picture count or count of differing safe pixels is missing; or a Direct3D or Metal row has none. [reference-caps] | `caps.ts` refuses each; goldens `[caps-file]`. The goldens' `cap` field is read as before. | R3 |
| R66 | The fixed scene files are not the ones the recorded hashes were made from (corrupted, redrawn, or a line-ending change), so two machines compare different inputs. [fixed-inputs] | The hash file has the SHA-256 of each scene file too, and the case checks it first. The packed file is binary to git. | R3 |
| R67 | The fixed set loses scenes, or does not hold every instance kind and the three scales, and the hash case passes over less than it says. [fixed-cover] | The case requires 50 scenes with a recorded line each, and that they hold boxes with a gradient, a border, a shadow, a clip and none of these, glyphs, clipped and mirrored glyphs, and scales 1, 1.5 and 2. | R3 |
| R68 | Another platform's output differs and the case says only that two hashes are unequal, or the hash leaves out what differs (the safe pixels, the owners). [differs-said] | The hash covers the picture, the safe pixels, draws, owners and findings. A difference lists each scene, how many pixels of the picture differ from the recorded one and by how much. | R3 |
| R69 | An adapter's recorded way of blending is the wrong one, so correct pictures fail or a wrong blend passes. [way-right] | `caps.ts` refuses an entry whose own way measured worse than the other; goldens `[caps-file]` states the way of every measured row; both measurements judge with the recorded way, fail on it alone, and print and save what the other way gives on the same pictures. | R3 |
| R70 | An adapter without a record passes and the run does not say that its way is unmeasured. [unmeasured-said] | The lookup gives `exact` and marks it as not recorded (goldens `[caps-file]`); both measurements print which way they used and whether it is recorded. | R3 |
| R71 | The way is ignored somewhere, so one comparison uses `exact` and another `rounded`. [way-everywhere] | `judge` takes the way as an argument without a default; every comparison with a GPU looks it up for the adapter that drew the picture (`reference.test.ts` included). | R3 |
| R72 | With `rounded`, the alpha stays unrounded, or `1 - a` uses the exact alpha. [alpha-rounded] | The hand-worked red of app 1299: three draws give 197 with `exact` and 200 with `rounded`, and 197 again when `1 - a` is exact. | R3 |
| R73 | The source margin is missing with `rounded`, or is also applied with `exact`. [source-margin] | White at opacity 0.5 over white gives 255 both ways; the pixel is safe with `exact` only, because its source is on a rounding tie. | R3 |
| R74 | A source channel is rounded down, or by another rule than the output's. [source-rounding] | Half red over white: 255, 128, 128 with `exact` and 255, 127, 127 with `rounded`, because 127.5 goes up. | R3 |
| R75 | The fixed-scene hashes cover only one way, so the other may differ between machines unnoticed. [both-ways] | `hashes.txt` holds an output hash per way for every scene; `hashes.ts` and the case compare both and name the way that differs. | R3 |
| R76 | The rule blends or caps as another adapter does: a child falls back to WARP in the middle of a run, or the key is read from an old cache directory. [adapter-probe] | The key is read from a probe child with a new cache directory of its own. Every case child's adapter line must be the probe's, or the case fails. | R4 |
| R77 | A plant run has the shader cache off, so no `key.txt` is written and the key is missing or stale; or the probe draws with the plant. [probe-honest] | The probe runs with the cache on and without `SCX_PLANT_BUG`, whatever the run has set. A plant run that cannot probe fails with that, not with the rule's name. | R4 |
| R78 | A pixel over the cap of its class passes because only the ceiling is checked, or an adapter without a record is held to less than the ceiling. [class-cap] | `judge` takes the three class caps. In a passing picture, one pixel altered by cap + 1 fails in its class and one altered by cap passes. An adapter without a record gets 2 for each class and the run says so. | R4 |
| R79 | A case is left out (a draw error swallowed, no adapter) and the rule passes over fewer cases than it says. [all-compared-4] | Every started case is compared or fails. The run fails when the number compared is not the number started, and on Windows and macOS when the binary or the adapter is missing. On Linux with no native build it says SKIPPED. | R4 |
| R80 | The app threw and drew a part of its tree, which the reference and the GPU agree on. [app-errors] | An app that reports an error fails the case. | R4 |
| R81 | The snap reuses the kept frame, so the picture is not a whole paint of the scene. [snap-cold] | The snap is cold; a reply that says kept or incremental fails the case. | R4 |
| R82 | The first line of a failure holds a time, a temporary path or a count that changes, so the replay of a token never fails "the same way", or two different failures read alike. [stable-line] | The first line holds the rule's name, the pixel and both values only. The plant run requires the same line from the token. | R4 |
| R83 | A plant fails on a fixed case, which tear does not shrink, so "shrinks to 5 nodes" proves nothing about the generated apps. [fixed-apart] | The fixed overlap cases are a test of their own that runs on every commit. The plant run runs the generated rule only and checks its node count. | R4 |
| R84 | The kept files do not replay the failure (the way of blending or the caps are missing, or the files are those of an unshrunk case). [replay-alone] | `bun tools/ref/replay.ts <scene.bin> <gpu.rgba>` needs no app and no GPU. The plant run replays the folder the failure names and requires the same pixel and values and exit code 1. | R4 |
| R85 | A plant's text is replaced in another shader than the one it is for, or in only one of two that share it. [plant-target] | Each shader plant names its shaders; the text must occur exactly once in each of them. | R4 |
| R86 | The check that stops a plant whose text is missing or double is never seen to work. [guard-seen] | Two planted names with such a text exist in planted builds only; a case runs each and requires exit status 2 and the plant's name on stderr. | R4 |
| R87 | A release executable holds a plant's name or replacement text. [release-clean] | The release job of CI searches each release executable for every plant name and replacement text of the reference's plants. | R4 |
| R88 | A shader plant is not caught because its text no longer does what its name says since the box shader takes its offset from the pixel's position. [plant-still-bites] | Each plant is run, not read: the rule must fail with it on hardware D3D11 and on WARP. | R4 |
| R89 | The report week of hosted macOS never ends, or the switch that only reports also works on Windows. [report-ends] | The workflow names the last day. The switch is read on macOS only, prints the failure as a warning, and gates again after that day; on another system, or with a day that does not parse, the run fails. | R4 |
| R90 | A plant is left out of CI: not in the per-commit part, and the nightly run does not have it either. [plant-run-somewhere] | The plant run lists every plant it leaves to the nightly run; the nightly run runs all plants. A rule without a plant still fails the script. | R4 |
| R91 | The record of which old rules catch a plant was made with the new rule in the run, or with a warm shader cache that hid the plant. [old-rules-record] | Each old rule file runs on its own, without the new file, with `SCX_SHADER_CACHE=off`. | R4 |
| R92 | The nightly run draws the commit's 40 cases, not 1,000. [nightly-size] | The rule prints how many cases it compared; the nightly profile has 1,000. | R4 |
| R93 | Coverage floors are tuned to seed 1 and fail an honest run at another seed, or are so low that a lost state passes. [floor-room] | Floors are below the lowest share measured at six seeds and above zero; the measured shares are recorded here. | R4 |
| R94 | A share is counted from the app's spec, so a gradient that is clipped away or off the window counts as compared. [drawn-shares] | Shares are counted from the instances of the scene that own at least one pixel of the reference's picture. | R4 |
| R95 | The model is a copy of paint, or is bent to agree with it, and repeats its mistake. [model-apart] | The model is written from the schema, the decisions, the design and CSS, and committed before `paint.cc` is opened. The independence test covers its files with no new exemption. Every expected number in its cases is worked out by hand. A difference found in the engine is reported with its line; the model changes only on a decision. | R5 |
| R96 | The tree dump and the scene file show different states (an edit or a timer between them, another scale). [tree-frame] | One child writes both after the last edit with no step between them. The header's viewport and scale must be the ones asked for. | R5 |
| R97 | A paired number is compared loosely, so a small fault passes; or 32-bit floats cannot hold 1e-3 for a very large value and an honest engine fails. [tolerance] | 1e-3 device pixel, never widened: the model computes in 32-bit floats, in the order transform.h documents. 2e-3 off at 100 pixels fails; 5e-4 passes. An honest engine that still fails on a very large box is a question for the owner. | R5 |
| R98 | A NaN in an instance compares as neither above nor below the tolerance and passes. [nan-fails] | A value passes only when its difference is at most the tolerance. A NaN rectangle fails. | R5 |
| R99 | An instance that pairs with no node is skipped. [unpaired] | Every instance must be paired; the first that cannot be is a failure that says what it is and what was expected there. | R5 |
| R100 | A missing instance passes because its place is treated as one that may stay empty. [missing] | Only an instance that cannot change a pixel may be absent. A missing box, shadow or text each fails. | R5 |
| R101 | An extra instance passes. [extra] | A doubled box and a box no node asks for each fail. | R5 |
| R102 | Instances in the wrong order pass, because each one alone is right. [order] | The pairing is in draw order (shadow, box, text, children). Two boxes swapped, a shadow after its box and glyphs before their box each fail. | R5 |
| R103 | The specifications do not say whether paint emits something that cannot be seen (no alpha, outside the clip or the window), and the rule reports it missing or extra. [invisible-may] | Such an instance may be present or absent. When present, its numbers are checked like any other. | R5 |
| R104 | Two texts next to each other look alike, all their glyphs go to the first, and the second is reported missing. [glyph-split] | The pairing tries every split of a glyph run between the texts. | R5 |
| R105 | The dump has no glyph count, so a lost or doubled glyph inside a text is not seen. [glyph-count] | A stated limit: a text with an ASCII letter or digit that is inside its clip and the window needs at least one glyph. Shaping is not checked (design section 4). | R5 |
| R106 | The reach of a text is too tight and an honest overflowing, mirrored or stacked glyph fails; or it is so loose that a misplaced glyph passes. [glyph-reach] | The reach is the line box grown by one font size (1 px at least) and by what whole pixels can move it, long enough for the text's own length, through the node's transform. A glyph far outside fails; one moved by less than the slack passes, which is a stated limit. | R5 |
| R107 | A glyph is wrong in what the dump does decide (whole pixels, texel size, mirroring, color, opacity, clip) and only its position is looked at. [glyph-fields] | Each is a field of the pairing, and each has a failing case. | R5 |
| R108 | A color comes from another prop or node and only geometry is compared. [colors] | Fill, second stop, border color and shadow color are compared. | R5 |
| R109 | The comparison passes because nothing was compared (an empty scene, a tree with nothing on it). [compared-some] | Paired boxes, shadows and glyphs are counted and printed; a run with none of one of them fails. | R5 |
| R110 | The generator seldom makes a state (an odd angle, a mirrored shadow, a spread, nested clips, a level meter), so its formula is never compared. [coverage-tree] | Each has a fixed app that runs on every commit. Floors for the generated cases are set from six seeds when the rule first runs. | R5 |
| R111 | A new prop changes what paint emits and the model ignores it. [prop-unknown] | The model fails on a prop name it has no rule or stated reason to ignore. | R5 |
| R112 | Paint reads something the dump does not hold (a live slot binding; later, a scroll offset). [unseen-state] | A stated limit: the generated apps bind nothing and nothing scrolls yet. Anything that adds such state must add it to the dump first. | R5 |
| R113 | Culling leaves an instance out and the rule calls it missing, or the rule only checks what culling kept. [cull-off] | The rule snaps with culling off. Culling itself is checked by `retained-equals-full`. | R5 |
| R114 | Two nodes with the same numbers change places and no comparison of instances can tell. [twins] | A stated limit: the picture is the same. | R5 |
| R115 | The app threw and shows part of its tree, or there is no binary or adapter, and the run passes. [ran-honest] | An app error fails the case. A missing snap or scene file fails. Only Linux with no native build is skipped, and says so. Compared cases equal started cases. | R5 |
| R116 | The first line of a failure holds a node id, a time or a path that changes, so a token never fails "the same way". [stable-line-tree] | The first line holds the rule, the node's place in the tree, the field and both values. | R5 |
| R117 | A failure can only be seen again by building the app. [replay-tree] | The tree dump and the scene file are kept, and one command compares them with no app and no GPU. | R5 |
| R118 | A paint plant does not reach this rule, or another rule already catches it, and the new rule proves nothing. [plants-tree] | Each of the four plants must fail this rule, and each is run against every existing rule with the result recorded. One that an existing rule also catches is allowed and named. | R5 |
| R119 | A `text_input` or one of its props is refused by the model, or a prop with no effect yet changes what the model expects. [inert-element] | A `text_input` is a childless box painted like an empty view. The model names each prop that has no effect yet and reads none of them; a fixed app paints a `text_input` with some of them set. | R5 |

## The instances against the tree (R5)

The pixel comparison takes the instances as given, so a wrong number that paint puts into one is invisible to it. `expectedItems` (`tree-model.ts`, with `tree-geometry.ts` and `tree-dump.ts`) computes from the tree dump and the device scale what the instances must be, and `matchScene` (`tree-match.ts`) pairs them with the scene file, in draw order, within 1e-3 device pixel. The model is written from `schema/`, `docs/decisions.md`, the engine's READMEs, `transform.h`, the design and CSS, not from the painting code.

A dump holds the layout rect of each element (relative to its parent, logical points), every set prop and the text. It holds no device scale (the scene's header has it), no font metrics and no live slot binding. So glyphs are not placed: they must be on whole pixels, as large as their texels, mirrored as their node is, in their node's color, opacity and clip, and inside its reach.

### What the specifications left open

Each was answered before `paint.cc` was read. The third column names the document that settles it now.

| # | Question | Answer | Settled by |
| --- | --- | --- | --- |
| Q1 | Is an instance emitted that cannot change a pixel (nothing with alpha, outside the clip or the window)? | Either. Nothing says, and the picture is the same. When present its numbers are checked. | This file, row R103. |
| Q2 | Are radii fitted in the node's own points or in the scaled box? This differs under an uneven scale. | In the box as drawn, after the scale, so a pill stays a pill. The same for a clip's radius. The border width is cut to half the side of that box. | Tree README, rules fixed here; gpu README, paint primitives rows 2 and 3. |
| Q3 | What does `fill_level` shrink: the fill only, or the box instance? | Everything the box draws: fill, gradient, border and shadow, with the radii fitted to the shrunk box. The clip and the children keep the whole box. A box with no area draws no shadow either. | Tree README, rules fixed here; `fill_level` in `schema/props.json`. |
| Q4 | How do a shadow's radii grow with its spread? | A rounded corner grows by the whole spread, never below 0; a square one stays square. Nothing is fitted again. | Tree README, rules fixed here; `shadow_spread` in `schema/props.json`. |
| Q5 | Which way does a gradient's line go under a scale? | As the painted picture: a negative factor mirrors it, and an uneven factor turns it (the direction divided by each factor, then normalized). | Tree README, rules fixed here. |
| Q6 | What clip radius has an intersection whose edges come from both clips? | The larger. One clip that supplies all four edges lends its own. | Tree README, rules fixed here. |
| Q7 | Is the clip radius cut to half the clip box in the instance? | No. The shader does it. | Tree README, clip row 14. |
| Q8 | What is the fill of a box with `gradient_to` and no `fill`, or with neither? | No gradient; the fill is 0, 0, 0, 0. | Tree README, rules fixed here; `gradient_to` in `schema/props.json`. |
| Q9 | Is there a border without `border_color`, or without `border_width`? | Width 0, also for a color with alpha 0. The color field is then not checked. | Tree README, rules fixed here; `border_color` in `schema/props.json`. |
| Q10 | Where is a text's reach, and how many glyphs has it? | The node's box and a line as long as two em for each character, from inside the padding, plus one em around, through the transform. A line goes past the right of its box, and past the left too when the text may read from right to left. A text that wraps and may not fit has at most one line for each character, `max_lines` at most. The em around is at least 1 px, which is the smallest size glyphs are rendered at (engine/text/README.md). Each axis is then grown by 2 px for rounding (pen, glyph position, whole-pixel bitmap), 3 px on a mirrored axis, where the box's two edges are rounded as well. A text whose size rounds to 0 units has no glyphs. At most one glyph for each ASCII character that is not a space, and three more with an ellipsis; other scripts have no upper limit. At least one when the text starts with a letter or digit, its color has alpha, its size is 8 device pixels or more and its box holds it and is wholly in view. | Text README (an empty glyph, such as a space, gets no quad); the rest is this file, a limit of the model. |
| Q11 | Do an opacity, a border or a shadow need a threshold? | No. Opacity 0 and a scale of 0 hide the subtree; a shadow needs an alpha above 0 and a grown box with a size. | Gpu README, paint primitives rows 4 and 7. |

### The rule

`tools/tear/props/tree.prop.test.ts` runs the comparison on the generated apps of the reference rule, at scales 1, 1.5 and 2, and on fixed apps at all three: those of row R110, one for each row of the difference table below and a `text_input` (row R119). It adds three kinds of app that the shared generators do not make, or seldom: look apps whose boxes are mirrored and stretched, a rounded clip inside another, and a look app's box as a `text_input` on its own. It needs the native build and a GPU adapter, because the scene file comes from a `snap`. A failure keeps `tree.json` and `scene.bin` under `artifacts/tear/tree/`, and `bun tools/ref/tree-check.ts <tree.json> <scene.bin>` judges them again with no app and no GPU.

On hosted Windows (2027-01-01) all 85 frames of the 40 generated cases and the fixed apps compared equal: 3,504 boxes, 21 shadows and 562 glyphs, with a shadow in 13% of the generated cases and a glyph in 48%. Each of the four plants below failed the rule, replayed by token and from the kept files, and passed without the plant. That run had neither a `text_input` nor floors.

The floors of row R110 come from six seeds (1, 2, 3, 20261231, 20270101, 20270102) on the RTX 5070 Ti, 40 cases each. Shares in percent, in seed order:

| Label | Shares | Floor |
| --- | --- | --- |
| `box` | 98, 100, 100, 98, 90, 100 | 85 |
| `shadow` | 13, 13, 15, 20, 13, 18 | 2 |
| `glyph` | 40, 53, 50, 40, 50, 45 | 15 |
| `text_input` | 23, 20, 18, 25, 15, 25 | 2 |
| `scale:1` | 35, 38, 38, 35, 23, 40 | 10 |
| `scale:1.5` | 30, 35, 28, 25, 35, 35 | 5 |
| `scale:2` | 35, 28, 35, 40, 43, 25 | 10 |

At the share pooled over the six seeds, a 40-case run misses each floor with a probability below 1e-4 (binomial), except `shadow` (1.5e-3), whose floor is one case, the lowest that gates at all. The nightly run draws 1,000 cases, where the shares stay close to the pooled ones. `glyph` was 30 while the `text_input` apps still held texts; with a `text_input` on its own its lowest share fell from 50 to 40, and at the pooled 46 a 40-case run would have missed 30 about once in 80 seeds. A run that fails also counts its shrink trials, so the shares it prints are not the seed's.

The 1,000-case runs found two disagreements about glyphs, both pinned in `tools/tear/pins`. At seed 20261231 a text whose size rounds to 0 in the font's 1/64 px units drew 1 px specks: an error of the engine, which now draws none (`text-with-no-size.ts`). At seed 20270101 a text drawn at 0.875 px had a glyph 0.09 px below the model's bound: an error of the model, which had left no room for the 1 px size glyphs are rendered at or for whole pixels (`small-text-past-its-box.ts`). The bound is now 2 px wider an axis than before, 3 px on a mirrored one, and up to 1 px more again under a 1 px text size, so a glyph misplaced by that much more passes. None of the four plants moves or mirrors a glyph; the "the bound on where a glyph is" cases of `tree-match.test.ts` show what the rule still notices. It does not see a glyph in the wrong place inside the reach: off by a few pixels, in the wrong order within its line, or placed as if its mirrored text were not mirrored where the line fits the reach both ways.

The rule has four planted bugs in `paint.cc`, in debug and asan builds only; `tools/tear/release-clean.ts` looks for their names in release executables. Each changes what paint emits and nothing else, so a rule that compares the engine with itself mostly has the fault on both sides, and `picture-equals-reference` draws its reference from the faulty instances.

Each plant was run against every other rule file and model on its own (seed 1, shader cache off, RTX 5070 Ti, 2026-12-31). Three pass them all. The existing rule `invisible-changes-nothing` (`props/metamorphic.prop.test.ts`) also catches `paint-clip-radius-of-above`: a clip as big as the viewport, put around the app, changed 1 pixel by 4.

| Plant | Fault | Existing rules |
| --- | --- | --- |
| `paint-border-unscaled` | A border's width stays in points on a scaled device. | All pass: both pictures of a comparison have the same thin border, and no rule states a width. |
| `paint-gradient-unmirrored` | A mirrored box keeps the gradient's direction. | All pass: no rule compares a box with its mirror image. |
| `paint-shadow-axis-swapped` | `shadow_x` and `shadow_y` change places, in drawing and in the reach culling uses. | All pass: culling and drawing agree, so culled, retained and full pictures are equal. |
| `paint-clip-radius-of-above` | A nested clip takes the radius of the clip above it. | `invisible-changes-nothing` fails too; the rest pass. The clip's rectangle is right and only its corners differ. |

### Where the model and `paint.cc` differ

Found by reading `engine/tree/src/paint.cc` at `aa7d462` once, after the model was committed. None was run. Each was then decided, written into the document named above, and the side that was wrong changed to follow it. The lines are those of `aa7d462`.

| # | `paint.cc` | Paint then | Model then | Decided |
| --- | --- | --- | --- | --- |
| 1 | 738-748 | The shadow is made from the box `fill_level` shrank, with radii fitted to it. | From the whole box (Q3). | As paint: the model changed. |
| 2 | 743-744 | A shown box of no size has no box and no shadow, whatever the spread. | Can still ask for the shadow. | As paint: the model changed. |
| 3 | 596-598, 769 | A gradient needs `fill`; `gradient_to` alone draws nothing. | Expects the gradient (Q8). | As paint: the model changed. |
| 4 | 771-773 | The border width is not cut to half the side (the shader does it). The gpu README, paint primitives row 2, says paint cuts it. | Cuts it. | As the model and the gpu README: paint changed. |
| 5 | 600-603, 772 | A border color with alpha 0 gives width 0. | The scaled width. | As paint: the model changed. |
| 6 | 651-693, 361-363 | Radii, and the clip radius, are mirrored and then fitted to the scaled box. | Fitted in the node's points (Q2). They differ only under an uneven scale. | As paint: the model changed. |
| 7 | 813-815 | A shadow radius above 0 grows by the whole spread; no easing when it is below the spread. | Eased as CSS (Q4). | As paint, which is Rune's rule: the model changed. |
| 8 | 817-825 | Shadow radii are not fitted again to the grown box. | Fitted again. | As paint: the model changed. |
| 9 | 27, 622-624 | Sigma is at most 500 device pixels. | No maximum. | As paint: the model changed. |
| 10 | 697-715 | A gradient line is mirrored but not turned by an uneven scale. | Turned (Q5). | As the model: paint changed. |
| 11 | 120-129 | An intersection equal to one clip takes that clip's radius; otherwise the larger of both. | The larger of every clip that supplies an edge (Q6). They differ when the inner clip is inside the outer one and shares an edge. | As paint and the tree README: the model changed. |

## The tear rule (R4)

`picture-equals-reference` (`tools/tear/props/reference.prop.test.ts`) draws 40 generated apps and three fixed overlap pictures (43 in all) on each commit. Each case is one child with the engine checks on and one cold snap. The GPU's picture must match this renderer's: no finding, every safe pixel exact, and no pixel over the cap of its class for the adapter. A failure prints the pixel, both values and the owner instance, and keeps the files under `artifacts/tear/ref/`. To replay them with no app and no GPU:

```sh
bun tools/ref/replay.ts <scene.bin> <gpu.rgba>
```

### Results (Windows, RTX 5070 Ti, D3D11, this PC)

At seeds 1, 20261231, 7, 99, 12345, 31337, 5 and 424242 every picture was compared and there was no picture finding. Seed 1 also passes on WARP. A case takes 544 to 632 ms to draw and 24 to 33 ms in the reference (WARP, seed 1: 470 and 29).

| Coverage item | Floor (% of generated cases) | Lowest of the eight seeds |
| --- | --- | --- |
| not blank | 70 | 85 |
| gradient | 2.5 | 5 |
| border | 3 | 8 |
| blurred shadow | 3 | 8 |
| clip with a radius | 3 | 10 |
| glyph | 35 | 53 |
| mirrored | 5 | 18 |
| opacity | 20 | 35 |
| fraction of a pixel | 18 | 28 |
| three or more deep | 25 | 43 |
| scale 1 / 1.5 / 2 | 15 each | 30 / 28 / 25 |
| safe pixels (% of pixels) | 75 | 85.11 |

Each of the ten plants fails the rule on D3D11 and on WARP, shrinks to 5 nodes or fewer, replays by token and from the kept files, and passes without the plant. An honest run straight after the WARP plant run passed on WARP and on D3D11.

Hosted macOS only reports this rule and its plants up to the day `REF_REPORT_LAST_DAY` in `.github/workflows/native.yml`. The week starts at the merge: whoever merges sets that day to seven days after the merge.

The 1,000-case run (seed 20261231) compared 1003 of 1003 pictures with no finding on D3D11 (569 ms to draw, 27 ms in the reference, 610 s in all) and on WARP (456 ms, 26 ms, 496 s), with 93.40% safe pixels. The release build holds none of the 12 plant names and 7 replacement texts, here and on hosted Windows. The CI times are in `tools/tear/README.md` under "R4".

Not checked: hosted macOS, which runs on a schedule from `master` only, so neither the rule nor the report week has run there.
