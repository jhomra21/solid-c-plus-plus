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
| `paint.h` | Walks the tree into a `gpu::Scene`, parent first, children in order, with draw runs so a rect painted later hides earlier text. Reads only the tree and the live slots (`live_slots.h`). Paint-only props: `translate_x`/`translate_y` shift a node and its subtree, `fill_level` fills the bottom fraction of a box. Culling is per node and per subtree: each node caches the reach of itself and all its descendants (`SubtreeBounds`), and a subtree whose reach is off the window is skipped whole. |
| `dump.h` | The tree as stable JSON (ids, types, keys, props in schema order, rects, children). |
| `builder.h` | Rune-style `el()`, `col()`, `row()`, `text()`; `build(document, root)` lowers it to ops. |

## Rules the decoder follows

- A batch is all or nothing. Ops after the last COMMIT stay in the buffer for the next batch. With no COMMIT nothing runs and the result is `pending`.
- `flushChunk`: the buffer's ops and strings are copied into a pending chunk and the buffer is emptied, so each chunk has its own string arena (offsets are per chunk). Chunks may not contain COMMIT. They are applied, in order, before the buffer's ops at the next COMMIT. A chunk that is malformed is refused when flushed and the next apply drops the batch with that reason.
- `frameSeq` in COMMIT must be above the last applied one.
- Ids: writer allocated. CREATE needs an id whose slot is free and whose generation matches the slot. A destroyed slot's generation goes up, so old ids are stale.
- A text element's children are text nodes only (`CREATE_TEXT`), and its content is their concatenation. A text element is a layout leaf.
- LISTEN and BIND_LIVE are stored on the node (the event buffer is M3). Paint reads a binding's slot each frame (`LiveSlots`, relaxed atomics, written by the engine's own code and never by JS); BIND_LIVE on a layout prop is refused (`prop_type_mismatch`, failure 31) because a slot write does not run layout. ANIMATE and COMMAND are validated and then ignored; the result counts them (`animatesIgnored`, `commandsIgnored`), so they are never silent.

## Threading

One thread (D-13, D-23). `Document` is not thread safe. Painting and the dump take a `const Tree&`.
