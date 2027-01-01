# CPU reference renderer: design (D-64)

Status: accepted by the owner on 2026-12-30 with R5 included (D-64). Since this was written, tear T5b has built the adapter key, the cap comparison, `caps.json` and `measure.ts` in `tools/ref/`, and the goldens use the cap; the design uses those as they are. Written 2026-12-27 from the checkout at 1fc51c5, the nightly fix (e1066d9, on master since, cited as `e1066d9:`), and Rune at fe9b5cfd (cited as `rune:`).

Decisions followed: D-64 (the reference is its own milestone after Phase 2 M7, cap per channel, zero outlier pixels), D-18 (failure list before code), D-63 (generated apps, planted bugs, TypeScript hosts in Bun), D-65 (old tests stay), D-31 (blending in sRGB-encoded space), D-51 (glyph texels read exactly), D-24 and D-25 (lint).

## 1. Goal, non-goals, and what it catches

**Goal.** A second, separately written evaluator of what a frame's draw instances must look like, run on the CPU, compared pixel by pixel with what the GPU renderer drew for the same instances. It answers one question the D-63 rules cannot: "every path agrees, and the picture is still wrong" (`docs/decisions.md` D-64, `e1066d9:docs/decisions.md:653`; `plans/tear-adoption-design.md` section 9, first row).

**Non-goals.**

- Not a shipping renderer, not a fallback, not a CPU first frame (D-41 stays open on its own).
- Not a check of layout, shaping or glyph outlines. FreeType and HarfBuzz output is taken as given.
- Not a proof that the drawing model is beautiful. It proves the GPU evaluates the stated model. Section 3.9 adds small analytic checks of the model itself.
- No CPU golden hashes and no bit-exact CPU output across machines. Rune pins those (`rune:research/24-reference-renderer.md:55`); we do not need them, because the comparison has a cap.
- Not fast. It only has to fit the tear budget.

**Why today's rules miss these.** Every tear picture rule compares the engine with itself: retained against full repaint, culling on against off, a moved scene against the unmoved one (`e1066d9:tools/tear/props/pixels.prop.test.ts:115-119`, `e1066d9:tools/tear/hosts/shots.ts:99-131`). All of those run the same WGSL, the same pipeline state and the same paint code. A fault there is the same on both sides. The goldens were made by that same code, so a fault present when a golden was made is baked into it. Only the hand-computed probes (`paint-lab`, `clip-transform`, `hello` against Rune) say what a pixel should be, on a few fixed scenes.

**Bug classes it catches, each with an example.** "Caught" means: the reference gives a different picture, on every backend.

| # | Class | Example bug | Why today's rules pass |
| --- | --- | --- | --- |
| 1 | A wrong coverage formula in a shader | `edge_coverage` returns `clamp(1.0 - d)` instead of `clamp(0.5 - d)` (`engine/gpu/src/shaders.cc:43-45`): every box is half a pixel fatter | The same on every path; a translated scene is still its own translate |
| 2 | Wrong composition inside one instance | The fill under a border is weighted `cov_outer * (1 - ring * a)` instead of `cov_outer - ring * a` (`shaders.cc:153`): a bright fringe at every bordered edge, up to about 64 levels | Same on every path |
| 3 | Premultiplication and blend state | The pipeline's source factor becomes `SrcAlpha` (`engine/gpu/src/pipelines.cc:79-83`), so alpha is applied twice; or a gradient mixes straight colours (`shaders.cc:130`) | Same on every path; one fixed probe exists (`engine/gpu/README.md:106`, row 8 of the paint primitives table) |
| 4 | Glyph texel choice | The fragment reads `floor(texel + 0.5)`: every glyph loses its first column (`shaders.cc:209`). This is the class Rune's oracle found, 83 levels (`rune:research/24-reference-renderer.md:137-140`) | Same on every path, and D-51's guarantee is "by construction", not tested at fractional positions (`engine/gpu/README.md:61`) |
| 5 | Clip evaluation | The clip's corner radius is ignored (`shaders.cc:48-51`) | `clip-holds` only checks that more text past the edge changes nothing (`pixels.prop.test.ts:140-155`) |
| 6 | Attribute layout or upload | A colour attribute bound as the wrong format, a run drawn from the wrong first instance, the mapped-upload path writing a section at the wrong offset (`engine/gpu/README.md:109-110`, rows 11 and 12) | Hashes agree with themselves |
| 7 | Target and readback | The red and blue swap of a BGRA target is dropped (`engine/gpu/src/renderer.cc:264-274`); the clear colour is wrong (`renderer.cc:419`) | Every snapshot has the same swap |
| 8 | Draw order and batching against pixels | A regrouped scene that is byte-correct but drawn with a wrong run offset | `RunBatcher::verify` checks the lists, not the pixels (`engine/tree/include/scx/tree/batch.h:57-62`) |
| 9 | A stale GPU atlas | The atlas texture is not uploaded after a change (`engine/scx/src/frame_renderer.cc:63-68`) in a way both snapshots share | Same on every path in one process |

Not caught by the pixel comparison, and why: faults in how paint turns a node into instances (wrong gradient direction for an angle, a border width not multiplied by the device scale, a text baseline one pixel off). Those are upstream of the input chosen in section 2. Milestone R5 covers them with a second, much smaller check.

## 2. Where the input is taken from

The frame is made in three steps: tree and layout, then `paint()` writes a tree-order `gpu::Scene` (`engine/tree/include/scx/tree/paint.h:82-116`), then `RetainedPaint::scene()` may regroup it (`engine/tree/include/scx/tree/retained_paint.h:44-46`), then the renderer draws it (`frame_renderer.cc:138-147`).

| Option | The reference re-implements | Left unchecked | Cost |
| --- | --- | --- | --- |
| A. Tree dump (props and rects) | All of `paint.cc` (transforms, clips, opacity, radii fitting, shadows, text placement, 1,034 lines) and both shaders | Layout, shaping | Large. Needs font metrics, so it needs FreeType or a metrics dump. A reference this big has its own bugs |
| B. Tree-order instances (`PaintFrame::order`) | Both shaders, the rasteriser's pixel rule, blending, the target | `paint.cc`'s formulas | Small: two instance kinds, about 500 lines |
| C. Batched instances (what the renderer receives) | Same as B | `paint.cc` and the batcher | Same as B |

**Choice: B, the tree-order scene, with the atlas bytes.** It is what Rune does (`rune:research/24-reference-renderer.md:6-7`, "evaluates Rune's current instance stream"). The GPU draws the batched scene and the reference evaluates the tree-order one, so the batcher sits between the two and is checked by pixels for free. Everything between the instance bytes and the read-back bytes is checked: upload, attribute formats, shaders, blend state, clear, target format, readback.

What B leaves unchecked is `paint.cc`. That gap is real (section 1, last paragraph). It is closed by R5: a short model that computes, from the tree dump, the numbers a few instance fields must hold, and compares numbers, not pixels. That keeps the pixel reference small and still reaches tree to pixel in two independent steps.

**How the scene leaves the engine.** The `snap` drive step (`engine/scx/src/drive.cc:181-202`) gets one more optional field, `scene`, a path. The step writes the tree-order scene of the frame it just drew, so the scene and the pixels are always of the same frame. Format, little-endian, one file:

- magic `SCXS`, version, viewport width and height, clear r g b as float32, device scale;
- the two instance strides (96 and 64, `engine/gpu/include/scx/gpu/instance.h:97`, `:227`), so a reader made for another layout refuses the file;
- counts, then the `PaintInstance` bytes, the `GlyphInstance` bytes, the runs (kind, first, count), then the atlas side and its R8 bytes (`engine/text/include/scx/text/font_engine.h:95-99`).

**Independence: what is shared and what is written again.**

| Shared with the GPU path | Why that is safe |
| --- | --- |
| The instance bytes | They are the input under test, not code |
| `schema/instance.json` (field offsets, formats, flag bits) | It is the contract. The C++ struct and the WGSL struct are both generated from it (`instance.h:1`, `shaders.cc:12-14`). If the generator is wrong, both sides are wrong together and the picture is still right |
| The CPU atlas bytes | See section 4 |
| The cap comparison helper and the adapter name | Pure test code |

Written again, from the specification in section 3 and never from the shader source: signed distance, edge coverage, border, gradient, shadow, clip, opacity, premultiplication, glyph texel choice, the pixel-centre rule, source-over blending, rounding to 8 bits, the clear.

**Enforcement.**

1. The reference is TypeScript in `tools/ref/`. It cannot include a C++ header or a WGSL string by accident.
2. `tools/ref/independence.test.ts` reads every import of `tools/ref/**` and fails on anything but `node:` modules, files in `tools/ref/`, and `schema/instance.json`. It also fails if any file there contains the text of a line of `engine/gpu/src/shaders.cc` longer than 30 characters (a copied formula).
3. The worker that writes R1 and R2 is given section 3 of this file and is told not to open `shaders.cc`, `bounds.cc` or Rune's `shader.rs`. The reviewer does read them.
4. Each formula has an analytic check (section 3.9) that ties it to arithmetic done by hand, not to the shader.

## 3. What the engine draws today, and the formula the reference evaluates

Listed from the source. There are two instance kinds and one flag word. Nothing else is drawn: no images, no paths, no offscreen groups, no blur other than the shadow (`engine/gpu/README.md:13`, `instance.h:48-58`, D-57 "no isolated groups").

Notation: all positions are device pixels, origin top left. A pixel `(i, j)` is evaluated at its centre `p = (i + 0.5, j + 0.5)`. Colours are 8-bit, straight alpha, divided by 255. "Premultiply" means `(r·a, g·a, b·a, a)`.

### 3.1 Which pixels an instance touches

- A box touches the pixels whose centre lies in its rectangle grown by 1 pixel on every side. A shadow grows by `1 + 3·sigma` (`shaders.cc:78-85`).
- A glyph touches the pixels whose centre lies in its rectangle, not grown (`shaders.cc:195`).
- The reference evaluates every such pixel inside the viewport. On a grown box edge the coverage is 0 by the formula, so the rasteriser's tie rule does not matter there. For a shadow the value at the quad edge is below 0.2% of alpha (`shaders.cc:79-80`). The reference reports a "finding" if a pixel centre lies exactly on a quad edge with a contribution of half a level or more (failure list row 6).

### 3.2 Rounded box distance and edge coverage

- Half size `h = (w/2, h/2)`, centre `c = rect.xy + h`, `q = p - c`.
- The corner radius is chosen by the quadrant of `q` (top left, top right, bottom right, bottom left), then limited to `min(h.x, h.y)` (`shaders.cc:35-41`).
- `d` is the signed Euclidean distance from `q` to that rounded rectangle, negative inside.
- Coverage is `clamp(0.5 - d, 0, 1)` (`shaders.cc:43-45`): a one-pixel linear ramp centred on the edge. For an axis-aligned straight edge this equals the exact covered area of the pixel.
- The reference computes `d` by regions (inside the corner square: distance to the corner's circle; else distance to the nearest straight side), not with the folded `abs`/`max` form.

### 3.3 Fill, gradient and border (flags without `kFlagShadow`)

- `cov` = outer coverage of 3.2.
- Fill colour: premultiplied `fill`. With `kFlagGradient` (`instance.h:52-54`): direction `g = gradient.xy`, line length `L = max(2·(|g.x|·h.x + |g.y|·h.y), 1e-4)`, position `s = 0.5 + dot(q, g) / L`, stops `a = gradient.z`, `b = gradient.w`. If `b - a > 1e-6`, `t = clamp((s - a)/(b - a), 0, 1)`; else `t = 1` when `s >= a`, else 0. The colour is the mix of the two premultiplied stops by `t` (`shaders.cc:121-131`).
- Border: `bw = min(border_width, min(h.x, h.y))`. With `bw <= 0` the result is `fill · cov` (`shaders.cc:140-143`).
- Else the inner shape is the box inset by `bw`, with radii `max(r - bw, 0)`. Its coverage `cov_in` is 0 when the inset box has no extent. The ring is `max(cov - cov_in, 0)`.
- Result: `border_premul · ring + fill · (cov - ring · border.a)` (`shaders.cc:144-153`). Stated as geometry: the border covers the ring; the fill is visible in the part of the shape the border does not hide, and the border hides it in proportion to its own alpha.

### 3.4 Shadow (`kFlagShadow`)

- `d` as in 3.2 for the shadow's own rectangle and radii.
- `sigma = blur`. With `sigma <= 0` coverage is the edge coverage of 3.2. Else coverage is `0.5 - 0.5 · erf(d / (sigma · sqrt 2))` (`shaders.cc:113-118`).
- Result: premultiplied `fill` times coverage. No border, no gradient.
- The shader uses a polynomial `erf` with error below 1.5e-7 (`shaders.cc:102-108`). The reference uses its own `erf` (a series or continued fraction to double precision). The model "blur by distance to the box" is exact for a straight edge and approximate near corners and for boxes smaller than the blur (`shaders.cc:110-112`); the reference evaluates the same model, because a true Gaussian would differ by many levels at corners and would not be an oracle for this shader. Section 3.9 measures the model's own error once.

### 3.5 Glyph

- Atlas side `S`. First texel `f = round(uv.xy · S)`, extent `e = round(uv.zw · S)`, may be negative for a mirrored glyph (`shaders.cc:190-196`, `paint.cc:932-944`).
- For pixel centre `p`, `u = (p - rect.xy) / rect.wh`, texel `k = floor(f + u · e)`, limited to the atlas (`shaders.cc:206-210`).
- Coverage is the atlas byte at `k` over 255. Alpha is `color.a · coverage · opacity`; the result is `(color.rgb · alpha, alpha)` (`shaders.cc:211-215`).
- Stated as intent (D-51): pixel `i` of an unmirrored glyph of width `n` reads column `x0 + i`; mirrored, column `x0 + n - 1 - i`. The reference computes it this way and also checks the preconditions that make the two forms equal: `rect.xy` whole numbers, `|e| = rect.wh`. A glyph that breaks them is a finding by itself, before any pixel is compared. Paint guarantees them today (`paint.cc:851-853`, `engine/text/src/font_engine.cc:364-369`, `:229-236`).

### 3.6 Clip, opacity

- With `kFlagClip`: clip rectangle and one radius (`instance.h:56-58`, `paint.cc:131-143`). Clip coverage is the edge coverage of 3.2 for that rectangle with the same radius on all four corners, evaluated at `p` (`shaders.cc:48-51`). The colour is multiplied by it. Without the flag the clip fields are not read (`engine/gpu/README.md:113`, row 15).
- The colour is then multiplied by `opacity` (`shaders.cc:165-168`). For a glyph the order is opacity then clip, which is the same product.
- There are no groups: opacity is already multiplied down the tree by paint (`paint.cc:185`, D-57). The reference has no group state.

### 3.7 Transforms, pixel snapping, device scale

All upstream of the instances. Paint applies translate and scale (`engine/tree/include/scx/tree/transform.h:64-91`), multiplies by the device scale (`paint.cc:954-961`), rounds text origins to whole pixels (`paint.cc:844-855`), and sizes the viewport with `round(logical · scale)` (`frame_renderer.cc:15-21`). Boxes are not snapped; a fractional box edge is anti-aliased by 3.2. The reference sees device pixels only. It checks the viewport mapping (a pixel at `(i, j)` in instance space is pixel `(i, j)` of the picture, `shaders.cc:53-57`). The generated cases run at scales 1, 1.5 and 2 so fractional boxes occur. R5 checks the numbers paint produces.

### 3.8 Blending, colour space, rounding

- The target is 8-bit UNORM, not an sRGB format; the offscreen target is BGRA8Unorm (`engine/gpu/README.md:7`, `engine/gpu/src/device_common.cc:31`). Blending is on the encoded values (D-31). There is no colour-space conversion anywhere, and the reference has none.
- Clear: `(clear.r, clear.g, clear.b, 1)` (`renderer.cc:417-419`), rounded to bytes.
- For each instance in draw order (`engine/tree/src/draw_items.cc:10-28`) and each pixel it touches: source `s` is the premultiplied result above, limited to [0, 1]. Destination `D` is the stored bytes over 255. Output is `s + D · (1 - s.a)` for all four channels (`pipelines.cc:78-85`).
- The output is rounded to the nearest byte, `floor(255·x + 0.5)`, and stored before the next instance. That is what an 8-bit target does. The exact rounding of each driver is the reason for the cap (section 6).
- **Two ways of blending (owner, 2026-12-31, D-64).** `exact`: the rule above. `rounded`: every channel of `s`, alpha included, is first rounded to the nearest byte, and the rounded alpha gives `1 - s.a`. Which one an adapter does is measured and recorded in `caps.json`; an adapter without a record is compared with `exact`, and the run says so.
- The read-back picture is RGBA, row 0 at the top (`engine/gpu/include/scx/gpu/renderer.h:113-117`). Alpha is compared too; it must stay 255.

### 3.9 Analytic checks of the model (pure TypeScript, no GPU)

They pin each formula to arithmetic done by hand, so the reference is not just a mirror of the shader:

- An opaque box on whole pixels: exact bytes inside, clear outside, no fringe.
- A box edge at x = 10.25: the edge pixel is 75% covered.
- 50% red over white is 255, 128, 128 (`engine/gpu/README.md:106`).
- An opaque border on a half-covered edge pixel shows no fill colour.
- A gradient from opaque red to transparent blue never raises blue.
- A shadow of a very large box, sampled across a straight edge, equals the exact Gaussian integral within 1e-6. The same test prints the largest error at a corner for sigma 2, 8 and 32, as a number for the record.
- The region distance of 3.2 equals a brute-force distance to a sampled outline within 1e-3.
- A 3 by 2 synthetic glyph, mirrored and not, reads the stated columns.

### 3.10 Later-phase primitives

Each of these must add its formula to the reference, its analytic check, and at least one plant, in the same milestone that adds the instance kind or flag. The scene file's version and stride fields make an old reader refuse a new layout, so this cannot be forgotten silently.

| When (plan phase, `plans/native-engine-plan.md:239-272`) | Addition | What the reference needs |
| --- | --- | --- |
| Phase 3 | Wrapped and multi-line text, selection and caret boxes, font fallback, maybe subpixel positions or colour glyphs | Nothing if they stay R8 glyph and box instances; a new rule for any filtered or RGBA atlas read |
| Phase 4 | Scrolling, scrollbars, springs, overlays | Nothing new if they are boxes and clips; more than one clip radius or a non-rectangular clip needs a formula |
| Phase 4, if D-57's "no isolated groups" is changed | Offscreen group opacity | A layer stack, as Rune's `layer.rs` |
| Phase 5 | Images (sampled textures, mips), SVG icons, the `Canvas` primitive | Bilinear and mip sampling rules, the image bytes in the scene file, one reference per canvas draw op |
| Any | A rotation or general affine transform (rejected for now, D-57) | The rasteriser's edge rule stops being trivial; Rune keeps rotation to quarter turns for this reason (`rune:research/24-reference-renderer.md:31-33`) |

## 4. Text

- **The reference uses the engine's own rasteriser output.** The scene file carries the CPU atlas (`engine/text/src/atlas.cc`, filled from `FT_Load_Glyph` with `FT_LOAD_RENDER | FT_LOAD_NO_HINTING`, `font_engine.cc:211-222`). Rune does the same and says so: its text cases "check sampling, not shaping correctness" (`rune:research/24-reference-renderer.md:72-73`). A second rasteriser would compare FreeType with something else, which D-15 already decided against and D-40 measured as different.
- **Checked:** that each glyph pixel reads the right atlas texel (3.5), mirrored glyphs, the tint and alpha, clip and opacity on glyphs, the order of glyphs against boxes, and that the GPU's copy of the atlas is the CPU's current one (the reference reads the CPU bytes at the moment of the snapshot).
- **Checked without pixels:** every glyph rectangle is on whole pixels and one texel per pixel (the D-51 precondition).
- **Unchecked, stated plainly:** glyph shapes and anti-aliasing (FreeType), shaping and advances (HarfBuzz), which glyph a character maps to, whether the uv rectangle points at the right glyph in the atlas (the reference trusts `uv`), the line's baseline and pen origin (R5 checks only that they are whole pixels and inside the node's reach), font fallback, anything not in Inter.
- The uv gap can be narrowed later at low cost: the font engine can report, per glyph id and size, a hash of its bitmap, and a rule can compare the atlas region under `uv` with it. Not in this design; listed in section 11.

## 5. Language, location, interface, and how tear runs it

**Language: TypeScript on Bun, in `tools/ref/`.** Reasons: tear's hosts and rules are TypeScript by decision (D-63 "Reach"); one implementation then runs the same on Windows, the Mac and the Linux job; a TypeScript file cannot share code with the C++ or the WGSL; doubles are closer to the true value than the GPU's float32, and the cap absorbs the rest. Rejected: a C++ library (`engine/ref`), because it would need a CMake target in every preset, clang-tidy, a WebAssembly build, and it would sit one `#include` away from the code under test. Speed is enough (section 9).

**C++ change, small.** The `scene` field of the `snap` step, written by a new file in `engine/scx/src` (about 80 lines), reading `PaintFrame::order` and `FontEngine::atlas()`. `scx-gen` gets it for free, it uses the same runner (`engine/scx-gen/CMakeLists.txt`). No change to the renderer, the shaders or paint, apart from the plants of section 8. Its failure rows go in `engine/scx/README.md` as the other drive steps' do.

**Files.**

```
tools/ref/README.md          the failure list of section 7, then results
tools/ref/scene.ts           readScene(bytes): RefScene, from schema/instance.json offsets
tools/ref/distance.ts        rounded-box distance, edge coverage
tools/ref/box.ts             fill, gradient, border, shadow
tools/ref/glyph.ts           texel choice, preconditions
tools/ref/render.ts          render(scene): RefFrame
tools/ref/compare.ts         compareWithReference, caps
tools/ref/caps.json          measured caps per adapter (section 6)
tools/ref/measure.ts         the per-adapter measurement run
tools/ref/*.test.ts          analytic checks, independence, the format
tools/tear/props/reference.prop.test.ts   the rule
```

**Interface sketch.**

```ts
type RefScene = {
  width: number; height: number; clear: readonly [number, number, number]; scale: number;
  rects: readonly BoxInstance[]; glyphs: readonly GlyphInstance[];
  order: readonly { glyph: boolean; index: number }[];
  atlas: { side: number; pixels: Uint8Array };
};

type RefFrame = {
  rgba: Uint8Array;            // what the picture must be
  owner: Int32Array;           // per pixel: index in `order` of the last instance that changed it, or -1
  drawsPerPixel: Uint8Array;   // how many instances changed it (saturating)
  safe: Uint8Array;            // 1 when the pixel must match exactly (section 6)
  findings: readonly string[]; // inputs the reference refuses to judge (non-finite, zero size, unaligned glyph)
};

function readScene(bytes: Uint8Array): RefScene;
function render(scene: RefScene): RefFrame;
function compareWithReference(ref: RefFrame, gpu: Uint8Array, caps: Caps): Difference;
// Difference: maxDelta, worstAt, pixelsOver, the first bad pixel with expected, actual and its owner instance decoded.
```

**The tear rule: `picture-equals-reference`.** In `tools/tear/props/reference.prop.test.ts`, added to `PICTURE_FILES` (`e1066d9:tools/tear/run.ts:151-159`) so it runs in the `pictures` job (`e1066d9:.github/workflows/native.yml:170-172`).

- Apps come from the existing generators: `editedAppGen` and `paintAppGen` (`pixels.prop.test.ts:98`), plus a fixed set of overlap cases (translucent boxes stacked, text over a gradient).
- Per case: one `scx-app --drive` child with the existing checks on (`SCX_DAMAGE_CHECK=1`, `SCX_BATCH=on`, `e1066d9:tools/tear/hosts/pixels.ts:19`), one cold `snap` with `raw` and `scene`, at a generated scale of 1, 1.5 or 2 and the 320 by 200 viewport (`pixels.ts:17`).
- The rule fails on any finding, any pixel over the cap, or any safe pixel that differs.
- A failure prints the shrunk `app.tsx` as every tear rule does, plus the pixel, expected and actual bytes, and the owner instance's fields. It writes `artifacts/tear/ref/<case>/{gpu.png, ref.png, scene.bin}` so a failure can be replayed without the app: `bun tools/ref/replay.ts scene.bin gpu.rgba`.
- Coverage shares the run must show, checked after the cases as the pixel rules do (`pixels.prop.test.ts:158-169`): a gradient, a border, a shadow with blur, a clip with a radius, a glyph, a mirrored node, opacity below 1, a fractional box edge, a pixel with three or more draws, each scale.
- Pins go in `tools/tear/pins/` as today.

**Lint.** Oxlint's complexity limit of 10 (D-24) shapes the code: one small function per formula and per region, which is also what makes each analytically testable. No casts, no suppressions. The C++ addition follows D-25 and gets a `static_assert` on the header struct (D-58 D).

## 6. Tolerance

**The gate (D-64).** A per-channel cap, and zero pixels over it. No average, no share of pixels. The comparison reports the largest delta, where it is, and the count over the cap, like `compare` in `shots.ts:99-121` and Rune's `compare` (`rune:crates/rune-ref/src/compare.rs:22-56`).

**Where a difference can honestly come from.** The reference rounds each blend to a byte from a double. The GPU rounds from float32, and a driver may round a tie the other way or quantise at a slightly different point. One draw can differ by one level at a rounding boundary. Several draws over one pixel can add up. Rune measured 1 for single draws and 2 for composites, with 3 on NVIDIA under D3D12 for an sRGB target (`rune:research/24-reference-renderer.md:96-128`). Our target is not sRGB, so that last case may not apply; unverified until measured.

**Two caps per adapter, by pixel class.**

- `single`: pixels changed by exactly one instance.
- `composite`: pixels changed by two or more.
- Starting ceiling: 2 for both, Rune's number. A measured value above 2 on any adapter is not written into the file by a worker. It goes to the owner with the scene that produced it.

**Measurement (`bun tools/ref/measure.ts`).** For the adapter in use it runs a fixed corpus: 2,000 generated apps at seed 1, the paint-lab and hello scenes, and each instance kind alone. It prints, per pixel class and per primitive kind, the largest delta and the histogram of deltas (how many pixels at 0, 1, 2, more). The caps written to `tools/ref/caps.json` are the measured maxima, keyed by backend, adapter kind and vendor id (`renderer.h:83-92`), with the date, the driver string and the corpus size. Adapters to measure: hardware D3D11 and D3D12 on the PC, WARP locally and on the hosted Windows runner, Metal on the M3 Pro, the hosted macOS runner's paravirtual Metal, and later Chromium's D3D12 for WebAssembly. An adapter with no row uses the ceiling and the run prints that it did.

**What keeps the cap from hiding a real bug.**

1. Zero outliers. One pixel over fails.
2. Safe pixels must match exactly. A pixel is safe when every instance that touches it has coverage exactly 0 or 1 there, glyph coverage 0 or 255, and every blend result is at least a quarter level away from a rounding boundary. Flat interiors are safe, and a wrong colour, opacity or premultiplication of even one level shows there. The share of safe pixels per run is printed and has a floor. With the `rounded` way (3.8) every channel of the source must also be at least a quarter level away from a rounding boundary, before it is rounded.
3. The caps are measured maxima, not round numbers. If an adapter measures 1, its cap is 1.
4. The caps file changes only in a commit that says which adapter, which scenes and which histogram. The rule test fails if a cap in the file is above the ceiling.
5. The plants of section 8 include one that is one level wrong everywhere and one that is geometric and small. Both must fail on every adapter the plants run on. This is the standing proof that the cap is not too loose (the same idea as `half-pixel-still-fails`, `e1066d9:tools/tear/README.md:436`).
6. The histogram is kept per nightly run. A rise in the share of pixels at the cap is printed as a warning, not gated.
7. A geometric or texel mismatch is never answered by a higher cap (D-64). The answer is a fix or a finding.

**Relation to the pending per-adapter cap measurement of D-64 ("T5b").** T5b is the working name for D-64's sentence "The cap is measured per adapter ... before the switch ... part of tear milestone T5" (`e1066d9:docs/decisions.md:651`), which is not done: `tools/e2e/golden.ts:17-21` still has 2 levels and a 0.5% share. The two pieces of work need the same three things: a name for the adapter, a comparison with a cap and zero outliers, and a place to record caps. So:

- Build those once, in T5 (section 11): the adapter key, the cap comparison (generalised from `shots.ts`), and `caps.json`. `compareWithReference` uses them in R3.
- The T5 run compares each adapter's pictures of the existing goldens with the checked-in golden files and records that delta. That is the D-64 measurement. R3 adds the reference's column.
- The reference makes the cross-adapter number easier to trust: if adapter A is within `a` of the reference and B within `b`, A and B are within `a + b` of each other, on any scene, not only on the goldens.
- The switch of `golden.ts` from D-57's 0.5% to zero outliers is the last step of T5, with the measured numbers. It needs only the three shared pieces.

## 7. Failure list, written before code (D-18)

Every way the reference or the comparison could be wrong, or pass falsely. The name in brackets becomes the test or step that proves the row.

| # | How it goes wrong | Check |
| --- | --- | --- |
| 1 | The reference repeats the shader's bug because it was written from the shader. [written-apart] | The independence test of section 2; the brief of section 2 point 3; every formula has an analytic check with numbers worked by hand (3.9) |
| 2 | The reference is wrong on its own and the cap hides it. [analytic] | The analytic checks are exact or within 1e-3, far below a level; the safe-pixel rule; the plants |
| 3 | The scene file is not the frame that was drawn. [same-frame] | The scene is written by the `snap` step from the frame it drew; a case changes the tree between two snaps and requires the two scene files to differ and each to match its own picture |
| 4 | The reader decodes the bytes wrongly and both sides still agree (for example red and blue swapped in the reader and by a GPU bug). [layout-read] | Offsets come from `schema/instance.json`; a test builds one instance with a distinct value in every field, and requires each field back; strides in the header are checked |
| 5 | The comparison passes because the picture is blank. [non-blank] | A floor on the share of cases with pixels that differ from the clear colour, and on pixels owned by an instance, as `pixels.prop.test.ts:167` |
| 6 | A pixel centre lies on a quad edge and the two sides apply different tie rules. [edge-ties] | The reference reports any such pixel with half a level or more at stake as a finding; the count must be 0 on the corpus |
| 7 | The generator never makes a state, so its formula is never compared. [coverage-ref] | The coverage shares of section 5; the run fails below them |
| 8 | The cap is set to whatever makes the run pass. [caps-measured] | Section 6, points 3, 4 and 5 |
| 9 | The comparison uses an average or a share. [zero-over] | One altered pixel in a copy of a passing picture fails, at cap + 1; at cap it passes |
| 10 | The reference refuses a scene (a finding) and the rule treats that as a pass. [findings-fail] | A finding fails the rule; a test feeds a non-finite rectangle |
| 11 | A plant does not reach the shader, so the plant run proves nothing. [plant-in-shader] | Section 8: the substitution must match exactly once or the process exits with an error; the plant run requires the rule's own name in the failure |
| 12 | A planted shader is served from the shader cache of the honest one, or the reverse. [cache-off] | Plant runs set `SCX_SHADER_CACHE=off` (`engine/gpu/src/shader_cache.cc:105`); a test checks that an honest run after a plant run draws the honest picture |
| 13 | The GPU atlas is checked against a CPU atlas read at another time. [atlas-now] | The atlas is written in the same step as the pixels, after the draw; the atlas version is in the file and must equal the one the renderer uploaded |
| 14 | A full-atlas reset happens in the frame and the scene holds stale uv. [atlas-reset] | Paint already repaints the frame (`paint.cc:1013-1021`); a case with a tiny atlas forces a reset and must still match |
| 15 | Batched and tree order differ for an honest reason (overlap order) and the rule blames the shader. [order-first] | The engine's own `check_scene` runs first (`frame_renderer.cc:70-80`); a failure there is reported as that |
| 16 | The reference is too slow and its cases get cut. [time-ref] | Its time per case is printed and summed; section 9's numbers are checked against it; a total over budget is reported with a proposal, not cut |
| 17 | The Mac or WARP differs by more than the cap for a reason nobody understands. [adapter-finding] | It is a finding with its scene saved, sent to the owner; the cap is not raised |
| 18 | Floating point in the reference differs between Bun on Windows and on the Mac. [ref-same-everywhere] | A fixed batch of 50 scene files is rendered on both; the two outputs must be byte-equal, or the differing pixels are listed with their magnitude (a library `exp` may differ in the last bit; that is far below a level, and any byte difference is still reported) |
| 19 | The safe-pixel rule marks pixels safe that are not. [safe-is-safe] | The margin is a quarter level; the measurement run counts safe pixels that differ per adapter; that count must be 0 before the rule is gated |
| 20 | The scene step leaks into a release build's behaviour or cost. [scene-on-demand] | Nothing is kept or copied unless a `snap` asks for `scene`; the bench and allocation tests stay as they are |
| 21 | Clear colour, viewport size or scale in the file is not what was used. [header-true] | The picture's size must equal the header's; a case with a non-default clear and scale 1.5 |
| 22 | The reference and the GPU agree, and the model itself is wrong (the shadow is not a Gaussian at corners). [model-stated] | Not caught by the differential, by design. The analytic checks state the model's own error as numbers in the README; the hand probes and Rune parity stay (D-65) |
| 23 | A new instance field or kind is added and the reference ignores it. [layout-version] | The reader fails on a field of `schema/instance.json` it has no rule for; the stride check |
| 24 | The run has no native build or no adapter and reports a pass. [native-reported] | As the pixel rules: counted and printed, and the Windows and macOS jobs fail when the binary is missing (`pixels.prop.test.ts:57-62`, T1 row 18) |

## 8. Planted bugs

All are C++-side, compiled only with `SCX_PLANTED_BUGS` and chosen by `SCX_PLANT_BUG` (`engine/core/include/scx/core/planted.h:9-14`), listed in `planted.cc` and in `tools/tear/plants/plants.ts` as native plants of the rule `picture-equals-reference`.

**How a plant reaches a shader.** The shader text is assembled once per process in `rect_shader()` and `glyph_shader()` (`shaders.cc:229-239`). In a planted build those functions apply one text substitution when a shader plant is active: a `find` string and a `replace` string kept next to the shader. The `find` must occur exactly once; otherwise the function reports an error and the process exits with status 2, as an unknown plant name does (`planted.cc:85-90`). A release build has no such code (`planted::active` is a constant false there). Plant runs turn the disk shader cache off (row 12). `planted::chosen()` is read once on the main thread (`planted.cc:12-19`); the GPU worker only reads the already-built string, so `check_environment` must run before `RendererStart` is made. It does: `run_checked` calls `parse_run_flags`, which checks the plant, before it calls `run_headless` or `run_windowed` (`engine/scx/src/run.cc:72-97`).

| Plant | Where | What it does | Today's rules without the new one (measured, R4) |
| --- | --- | --- | --- |
| `shader-edge-full-pixel` | `shaders.cc`, the edge coverage both shaders share | Coverage `clamp(1.0 - d)` | Caught: `translate-invariant` and `retained-equals-full` |
| `shader-border-fringe` | `shaders.cc`, box shader | Fill weighted `cov_outer * (1 - ring * a)` | Not caught |
| `shader-gradient-straight` | `shaders.cc`, box shader | Mixes straight colours, then premultiplies | Not caught |
| `shader-clip-radius-zero` | `shaders.cc`, the clip coverage in both shaders | Clip corners square | Not caught |
| `shader-glyph-half-texel` | `shaders.cc`, glyph shader | `floor(texel + 0.5)` | Caught: `translate-invariant` |
| `shader-shadow-wide` | `shaders.cc`, box shader | Divides by `2 · sigma` | Not caught |
| `pipeline-alpha-twice` | `pipelines.cc`, the blend state | Source factor `SrcAlpha` | Not caught |
| `readback-keeps-bgra` | `renderer.cc`, the read-back | No red and blue swap | Not caught |
| `shader-one-level-dim` | `shaders.cc`, box shader | Multiplies the result by 254/255 | Not caught; the new rule's safe-pixel check catches it |
| `upload-first-glyph-twice` | `renderer.cc`, the draw of a glyph run | Draws glyph 0 in place of glyph 1 of each run | Caught: `disjoint-order-free` and `retained-equals-full` |

Each plant was run through every file of `test:props:pictures` and `test:props:trees` except the new one, with the shader cache off. `tools/tear/cost.ts`, which reads no picture, was not part of it. The goldens and probes of the E2E tests are not tear rules and were not run either.

Each plant must fail `picture-equals-reference` at seed 1 with the commit's case count, shrink to at most 5 nodes, replay by token, and pass without the plant, as `run.ts plant-props` already requires (`e1066d9:tools/tear/run.ts:14-23`). Four run per commit (`shader-edge-full-pixel`, `shader-glyph-half-texel`, `pipeline-alpha-twice`, `shader-one-level-dim`); the rest run nightly and in the proof run.

Reference-side check: the analytic tests are the proof that the reference is not the wrong one. No plant is put in the reference.

## 9. Time

All numbers are estimates until R4 measures them. Known inputs: one snapshot costs about 150 ms on the PC's debug build and 205 ms on the hosted Windows runner (WARP), 123 ms on hosted macOS (`e1066d9:tools/tear/README.md:128`, `:367`); a child start is about 0.3 s (`README.md:128`); the Windows `pictures` step is 51 s after the split (`e1066d9:docs/decisions.md:646`); files run four at a time (`run.ts:32-33`).

- **Reference cost.** 64,000 pixels. A full-viewport box is about 64,000 formula evaluations; in Bun I expect 5 to 15 ms. A generated app has about 9 nodes (`D-63` T1 results), most far smaller than the viewport. Estimate: 10 to 40 ms per case, well under the snapshot's cost. Reading two files of at most 1.3 MB (the atlas is 1,024 squared, `font_engine.h:131`) adds a few milliseconds. If the atlas write is slow on a runner, the step writes only the rows in use.
- **Per case.** One child, one cold snap with files, one render and compare: about 0.6 to 0.8 s on a hosted runner.
- **Per commit.** 40 cases: about 25 to 35 s of process time, about 10 s of wall time beside the other picture files. `pictures` goes from about 51 s to an estimated 60 to 90 s on Windows, under 240 s. macOS `pictures` has no figure in the repository after the split; unverified.
- **Plants per commit.** Four plants, each a rule run that stops at its first failure, then two replays: an estimated 10 to 20 s each. The `plants` job's current time after the split into `plants` and `model-plants` is not recorded with a number I could find (the README says only that the 310 s job became two, `README.md:579`). If it would pass 240 s, the reference plants get their own matrix part, `ref-plants`, as the reload plants did. `rules` is not touched.
- **Nightly.** 1,000 cases at the dated seed (`PBT_PROFILE=nightly`) and all ten plants: an estimated 12 to 15 minutes on Windows on top of the current 90 (`README.md:327`). The Mac nightly is the local run.
- **Measurement run (R3).** 2,000 cases plus the fixed scenes, per adapter: an estimated 25 minutes each, run by hand, not in CI.

## 10. Milestones

Each is one worker, linted, verified on Windows and on the Mac, and committed before the next (the D-26 rule). The failure list of section 7 goes into `tools/ref/README.md` in R0, before any code.

| # | Work | Exit on Windows and on the Mac |
| --- | --- | --- |
| R0 | The failure list. The `scene` field of `snap`, the file format, `scene.ts`. Rows 3, 4, 13, 20, 21, 23 | `drive.test.ts` cases: a hello snap writes a scene whose counts equal the `snap` reply's stats; the all-fields instance round-trips; a wrong stride is refused; with no `scene` field nothing is written and the picture hash is unchanged. `bun run lint`, `typecheck`, `test:e2e`, `test:asan` pass. The scene bytes of hello on the PC and the Mac are compared and the result reported (equal or which fields differ) |
| R1 | Boxes: distance, coverage, fill, gradient, border, shadow, clip, opacity, blending, clear. The analytic checks. The independence test. Rows 1, 2, 6, 10 | Every analytic check passes on both. `bun tools/ref/measure.ts --scenes paint-lab` prints the delta of every paint-lab scene without text against the adapter in use; no pixel over 2 on hardware D3D11, WARP and Metal, or each one over is listed as a finding with its scene |
| R2 | Glyphs, the preconditions, the atlas rows 13 and 14 | The glyph analytic check passes. The hello and cards scenes and the mirrored-text scene of `clip-transform` are within 2 with no finding on the three adapters, or listed |
| R3 | `measure.ts` in full, on T5's adapter key, cap comparison and `caps.json`; the reference's column in it; the safe-pixel rule measured (row 19), row 18 | `caps.json` has rows for hardware D3D11, D3D12, WARP and Metal with histograms in `artifacts/ref/measure/`. Safe pixels that differ: 0 on each. The 50 fixed scenes render byte-equal on the PC and the Mac, or the differences are listed. A short note for the owner with every number; any cap above 2 is a question, not a commit |
| R4 | The rule `picture-equals-reference`, coverage shares, the ten plants and the shader substitution, pins, CI wiring, the README results. Rows 5, 7, 8, 9, 11, 12, 15, 16, 24 | `test:props:pictures` passes with the rule at seed 1; each per-commit plant fails it, shrinks, replays and passes without the plant; the record of which existing rules each plant passes; every tear step under 240 s on the hosted Windows runner, with the measured times; on the Mac the same commands pass locally and the scheduled macOS run is green |
| R5 | The lowering check: from the tree dump (`engine/tree/src/dump.cc`) and the scale, a model computes what a few instance fields must be, and a rule `instances-match-tree` compares numbers within 1e-3 pixel. Scope: box rectangle and radii after fitting, border width, opacity product, shadow rectangle and sigma, gradient direction for 0, 90, 180 and 270 degrees and one odd angle, the clip rectangle and radius, glyph rectangles whole and inside the node's reach. Its own failure list and four paint-side plants (a border not scaled, a gradient mirrored, a shadow offset on the wrong axis, a clip radius taken from the wrong node) | The rule passes on both; each plant fails it and passes every existing rule, recorded. No GPU is needed, so it also runs in the ubuntu job on the WebAssembly module if that module gets the scene export; otherwise native only, stated |
| Later, not scheduled | The WebAssembly and Helium picture against the reference (needs a scene export in `engine/wasm`; local machines only, D-52). A `draw this scene file` tool, for synthetic instances and one-instance isolation, as Rune's generator has | Only when a finding needs them |

R0 to R4 are the milestone D-64 names. R5 is recommended (section 11).

## 11. Open questions for the owner

Open:

1. **Is R5 in the milestone?** Without it, a wrong number in `paint.cc` that every path shares is still invisible. Recommendation: yes, as the last step. It is small, needs no GPU, and it is the other half of the gap D-64 names.

Settled in review (2026-12-27), because an earlier decision already answers them:

- **Order against the D-64 cap measurement.** D-64 puts the measurement and the golden switch in tear T5 and the reference after Phase 2 M7. That order stays. T5 builds the three shared pieces (adapter key, cap comparison, caps file) and R3 reuses them and adds the reference's own column. If the T5 numbers do not allow the switch, that goes to the owner.
- **The ceiling** is 2 for both pixel classes. An adapter that measures above it is a question for the owner, with its scenes (D-64: a cap is never raised to hide a mismatch).
- **The safe-pixel rule** stays. It is stricter than D-64 asks and uses no average.
- **Hosted macOS** reports its cap row for a week, then gates.

## 12. Not verified

- That each plant in section 8 passes every existing rule. It is my reading of the rules; R4 records the truth.
- Every time in section 9. No build, test or benchmark was run for this design (a timing-sensitive run was using the PC).
- Settled on 2026-12-31 (D-64, `tools/ref/README.md`): how each GPU rounds in a blend. The RTX and WARP fit a source rounded to 8 bits, the M3 Pro an exact one.
- That Dawn's shader cache key includes the shader text. `engine/gpu/README.md:45` says so; I did not read Dawn. Row 12 does not depend on it.
- macOS `pictures` and current `plants` step times after the job split.
- That Bun's `Math.exp` and `Math.sin` give the same bits on Windows and macOS (row 18 tests it).
- Rune's `rune-ref` was read in part: `compare.rs`, `gpu.rs` tolerance code, the raster loop of `lib.rs:331-351`, the test names of `tests/differential.rs`, `Cargo.toml`, and `research/24`. I did not read `shader.rs`, `layer.rs`, `generate.rs` or `validate.rs` line by line.
- `drive.cc` line numbers are from the checkout; the file differs at e1066d9 (16 lines added), so they may be off by a few lines there.
