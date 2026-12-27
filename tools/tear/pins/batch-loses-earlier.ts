import type { AppSpec } from "../gen/spec.ts";

/** How the batch after the applied-later ones goes: it fails with nothing flushed, fails after a flush, or flushes and applies. */
export type LastBatch = "fails" | "fails-after-flush" | "applies-after-flush";

/** Where the app reads, which applies what has committed: nowhere, between two batches, or in the middle of the last one. */
export type Read = "none" | "between" | "inside";

export type Queued = { readonly spec: AppSpec; readonly last: LastBatch; readonly read: Read };

/**
 * Pin of a bug found in review of tear T5 part 3: a batch that committed and was not applied yet was lost when the next batch had to
 * flush (the engine refused a chunk holding a COMMIT and emptied the buffer) or failed (the writer reset the buffer). The app: one
 * View, one write to it from a timer, then ten inserts from a second timer due at the same time. The fix: both hosts apply what has
 * committed before they flush or discard. It is an .example of dropped-batch-keeps-earlier, so every commit runs it.
 */
export const BATCH_LOSES_EARLIER: Queued = {
  spec: { nodes: [{ parent: -1, kind: "View", style: [] }], edits: [] },
  last: "applies-after-flush",
  read: "none",
};
