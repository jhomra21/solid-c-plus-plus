import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug tear T5 part 3 found in packages/solid/src/op-writer.ts: a batch that failed after the writer had flushed a chunk
 * was dropped on the JS side only, and the engine applied the flushed chunks with the next commit. The app: two texts that fill
 * a small string buffer twice over, then a text too big for it, then a later style write. The fix is Host.discardChunks().
 * It is an .example of dropped-batch-applies-nothing, so every commit runs it.
 */
export const DROPPED_BATCH_KEEPS_CHUNKS: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "Text", style: [], text: "y".repeat(600) },
    { parent: 0, kind: "Text", style: [], text: "y".repeat(600) },
    { parent: 0, kind: "Text", style: [], text: "x".repeat(1025) },
  ],
  edits: [{ op: "style", a: 0, b: 0, c: 0, entry: { key: "width", value: 4321 }, flag: true }],
};
