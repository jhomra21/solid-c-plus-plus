# scx-tree

The engine's retained tree and everything that changes it. One mutation path (plan section 2, D-23): a writer fills the op buffer, the decoder validates and applies it, layout and paint read the result.

```
OpWriter -> OpBuffer -> Document::apply -> decode_batch -> Tree -> Layout (Yoga) -> paint -> gpu::Scene
 (builder)   (C++ owned)   (header checks)   (validate all,        (ids, props,       (rects in logical points)
                                               roll back on error)  text)
```

| File | Role |
| --- | --- |
| `schema.h` | Generated from `schema/`. Never edit it. |
| `node_id.h` | Ids: 24-bit slot index, 8-bit generation on top. The root is id 1. `IdAllocator` is the writer's free list. |
| `op_buffer.h`, `op_writer.h` | The u32 word buffer (header: `magic, protocolVersion, writeCursor, stringCursor, frameSeq`) with its UTF-8 string arena, and the writer with one method per op. The TS writer in M3 mirrors it word for word. A full buffer flushes a chunk through `ChunkSink`. |
| `decoder.h` | Frames, validates and applies a batch. The failure list is the header comment of `src/decoder.cc`; each item has an E2E case in `tools/e2e/ops-replay.test.ts`. |
| `document.h` | Owns buffer, writer, tree, layout and pending chunks. `commit()` is the writer's COMMIT then `apply()`. The tree is only reachable as const. |
| `tree.h` | Slots with generations, nodes, props. A batch runs in a transaction (copy on first touch), so a bad op restores the tree exactly. Each node also holds the cached subtree reach paint uses (`bounds`). Every change that can alter it (a new layout rect, a layout prop, text, insert or remove, a fill or translate prop, a binding, a rollback) clears it on that node and its ancestors with `invalidate_bounds`, and paint makes it again for the cleared path only. A live-slot value or `fill_level` never clears it. |
| `layout.h` | One Yoga node per element, rebuilt from the tree's dirty list. A text element is a Yoga leaf measured with `FontEngine::measure`. Rects are logical points relative to the parent. |
| `transform.h`, `hit_test.h` | The frame a node paints in (translate and scale about an origin, `window = scale * local + offset` per axis) and `hit_test(tree, live, x, y)`: the topmost node whose transformed box contains the point and that is inside every ancestor clip. Both read the tree and the live slots only. The runner's `--hit x,y` and `scx-ops-replay --hit x,y` print its answer. |
| `paint.h` | Walks the tree into a `gpu::Scene`, parent first, children in order, with draw runs so a rect painted later hides earlier text. Reads only the tree and the live slots (`live_slots.h`). Paint-only props: `translate_x`/`translate_y` shift a node and its subtree, `fill_level` fills the bottom fraction of a box. Since M3 paint also applies `clip`, `scale`/`scale_x`/`scale_y` and `origin_x`/`origin_y` (see "Clips, transforms and hit-testing" below). Culling is per node and per subtree: each node caches the reach of itself and all its descendants (`SubtreeBounds`), and a subtree whose reach is off the window is skipped whole. |
| `dump.h` | The tree as stable JSON (ids, types, keys, props in schema order, rects, children). |
| `builder.h` | Rune-style `el()`, `col()`, `row()`, `text()`; `build(document, root)` lowers it to ops. |

## Rules the decoder follows

- A batch is all or nothing. Ops after the last COMMIT stay in the buffer for the next batch. With no COMMIT nothing runs and the result is `pending`.
- `flushChunk`: the buffer's ops and strings are copied into a pending chunk and the buffer is emptied, so each chunk has its own string arena (offsets are per chunk). Chunks may not contain COMMIT. They are applied, in order, before the buffer's ops at the next COMMIT. A chunk that is malformed is refused when flushed and the next apply drops the batch with that reason.
- `frameSeq` in COMMIT must be above the last applied one.
- Ids: writer allocated. CREATE needs an id whose slot is free and whose generation matches the slot. A destroyed slot's generation goes up, so old ids are stale.
- A text element's children are text nodes only (`CREATE_TEXT`), and its content is their concatenation. A text element is a layout leaf.
- LISTEN and BIND_LIVE are stored on the node (the event buffer is M3). Paint reads a binding's slot each frame (`LiveSlots`, relaxed atomics, written by the engine's own code and never by JS); BIND_LIVE on a layout prop is refused (`prop_type_mismatch`, failure 31) because a slot write does not run layout. ANIMATE and COMMAND are validated and then ignored; the result counts them (`animatesIgnored`, `commandsIgnored`), so they are never silent.

## Clips, transforms and hit-testing: what can break (Phase 1 M3)

Written before the code, as the rule asks (D-18). Scope (D-57): `clip` (axis-aligned, rounded by the node's radii), `translate_x`/`translate_y`, `scale`/`scale_x`/`scale_y` about an origin (`origin_x`/`origin_y`, a fraction of the box, default 0.5, as CSS and Rune's `El::origin`), and a tree-only `hit_test`. Transforms are applied to paint and hit-testing and never to layout. Translate and scale only, so every box stays axis-aligned and a transformed box is its own bounding box.

**Rules fixed here.**

- A node's frame maps its local points to the window: `window = scale * local + offset` per axis. A child's frame is its parent's frame composed with the child's own translate and scale (translate is applied outside the scale, as CSS `translate() scale()`). Layout rects are never changed.
- `clip` clips what a node draws *inside* its box: its descendants, and for a text element its own glyphs. A view's own fill, border and shadow are not clipped by its own `clip` (CSS `overflow: hidden`).
- Nested clips intersect (axis-aligned rectangles). The clip instance carries one corner radius. **Limitation:** a view with different corner radii clips with its largest one; where two rounded clips meet, the radius of the clip that supplies the intersection's edges is used (both, when they are equal: the larger). Corners of the intersection that come from two different clips are not rounded exactly. Intersecting properly would need a per-corner clip radius in the instance.
- A clip with no area, or two clips that do not intersect, draw nothing under them, and nothing under them can be hit.
- Hit-test is half-open: a point is in a box when `left <= x < right` and `top <= y < bottom`, so a shared edge belongs to one box. Rounded corners are ignored. The window root is never a hit, text nodes are never a hit, and opacity does not matter (an invisible node still receives hits, as CSS).
- A scale of 0 on either axis hides the node and its subtree and makes them unhittable (nothing is divided by a scale). A negative scale mirrors: the box, per-corner radii, the gradient direction, a shadow offset and glyphs are mirrored, and `fill_level` still counts from the node's own bottom.
- Lengths that cannot stretch on one axis (radii, border width, shadow blur and spread, font size) scale by the smaller of the two scale factors, in absolute value. **Limitation:** under a non-uniform scale text and corners keep the smaller factor while the box takes both.
- A transform prop bound to a live slot is treated as a live translate is (D-50): its node is left out of its parent's bounds and always walked. A `clip` node bounds everything under it by its own box, so live motion under a clip does not force its ancestors to be walked.

Choices the design left open, as built: the scale prop pair is `scale` (both axes) with `scale_x`/`scale_y` overriding it per axis when set; `clip` is a u32 0 or 1 (a boolean in Solid); a clip's radius is the largest of the node's four corner radii after the usual fit; subtree bounds are kept in the node's own space before its transform, and a parent maps a child's bounds through the child's static transform (a negative scale swaps the edges); a text under a scale takes the smaller of the two factors for its font size, its line height and the glyph quads, and a mirrored line is placed by mirroring each glyph quad in the whole-pixel line box.

| # | How it fails | What stops it, and the test (`tools/e2e/clip-transform.test.ts` unless named) |
| --- | --- | --- |
| 1 | **Nested clips that do not intersect.** The inner clip's rectangle is wholly outside the outer one (a translated inner clip) and its children still show. | Intersection is empty, the subtree is not walked. Scene `clip-nested`: the probe pixels of `nowhere` and `ghost` are the page color, `--hit` there is `page`. |
| 2 | **A clip on a translated (and scaled) parent** clips at its untransformed layout place. | The clip rectangle is the node's box through its frame. Scene `clip-transform`: the visible stripe is exactly the transformed box (probes on both sides of every edge), and the hit table agrees. |
| 3 | **A child translated into view by a live slot under a clip.** The child is outside the clip box statically, a live translate brings it in, and it is skipped (stale bounds) or drawn outside the clip. | A live-translated child is walked and tested against the clip at draw time. Solid fixture `clip-live.tsx` on `scx-hello-solid`: culling on and off give byte-identical pictures, the child is inside the clip box, and the part past the box is not drawn. |
| 4 | **A clip (or transform) change that does not clear cached bounds.** A subtree skipped before the change stays skipped. | `clip`, `scale`, `scale_x`, `scale_y`, `origin_x`, `origin_y` are in the props that clear bounds (`reaches` in `tree.cc`). Fixture `clip-change.tsx`: after an update that moves a subtree into view only through each of these props, the picture equals a fresh process that starts with the new values. |
| 5 | **Text ink outside its box under a clip.** A glyph reaches past the line box; culling uses the box, or the glyph draws unclipped. | Glyph instances carry the clip (engine/gpu README), and the reach of a clipped text is cut by the clip, with its ink bounds first. Scene `clip`: the `label` text runs past the clip box and has no pixel outside it (a column of probes), with culling on and off identical (fixture `clip-live.tsx`). |
| 6 | **A hit on the clipped-away part of a node** returns it. | A point must be inside every ancestor clip. Hit tables of `clip`, `clip-nested` and `clip-transform`. |
| 7 | **A hit on a node with zero size** returns it, or the half-open test returns it for a point on its (empty) edge. | `left <= x < right` is false for `left == right`. Scene `zero` of paint-lab (a 0 by 0 box) and `transform`'s `zero`. |
| 8 | **A point exactly on an edge** hits twice (two boxes) or on neither (a gap). | Half-open, one box owns a shared edge. Hit tables: left and top edges hit, right and bottom edges do not, and two adjacent boxes in scene `transform`. |
| 9 | **Scale 0.** A division, a NaN or an infinite quad. | Nothing divides by a scale. A node with a 0 scale is not drawn and not walked; its children's text is never shaped at size 0. Scene `transform`: `zero` has no pixel and no hit, no GPU error. |
| 10 | **Negative scale.** An inverted rectangle (negative width) drawn as nothing or everything, glyphs not mirrored, corner radii on the wrong corners. | Boxes are normalized to a positive size, glyph quads are mirrored by a negative uv extent, radii and the gradient direction are mirrored. Scene `transform`: `flip` and `flipl` pixel probes, and the hit tables. |
| 11 | **A stale id.** A hit returns a destroyed slot, or an id that a recycled slot makes name another node. | A hit is found by walking the live tree and carries the slot's current generation. `tools/e2e/clip-transform.test.ts` (`[stale-id]`): a node is destroyed and its slot reused under a new generation by a replayed op script; `scx-ops-replay --hit` returns the new id, never the old one, and the old id is stale in the next replayed batch. |
| 12 | **A non-finite point or prop.** NaN compares false everywhere and can hit anything, or poison a frame. | A non-finite point is no hit; a non-finite transform prop (a live slot can hold one) reads as its default. `--hit nan,1` is a usage error. |
| 13 | **Culling that changes.** Subtree bounds that now include transforms visit more or fewer nodes in the Phase 0 scenes. | An identity transform takes the same arithmetic path as before. `tools/e2e/stress-daw.test.ts` (visited-node counts) is unchanged, and the A/B in `artifacts/bench/m3-ab-stress`. |
| 14 | **A clip radius that is more than half the clip box.** The signed distance has a seam. | The shader clamps the clip radius to half the smaller side, as it does for a box. Scene `clip`: `round` is a circle clip. |
| 15 | **Own shadow clipped by its own clip**, or a node's box lost under a clip. | Own drawing is not clipped by the node's own clip, only by its ancestors'. Scene `clip`: the `clipbox` fill is whole. |
| 16 | **A clip rectangle between pixels.** Anti-aliased clip edges disagree with the clipped content's. | One distance field decides coverage for the clip, in device pixels, and the culling slack covers its antialiased edge. |

## Threading

One thread (D-13, D-23). `Document` is not thread safe. Painting and the dump take a `const Tree&`.
