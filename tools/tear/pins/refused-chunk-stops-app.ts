import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug refused-chunk-drops-one-batch found: after the engine refused a chunk (a batch past the pending chunk limit), the
 * next apply reported a rejected batch, which stops the app, although the writer was about to drop only that batch. That apply was
 * a measure() or hitTest() later in the same batch, or the one before the drop. The fix: both hosts apply nothing while a chunk of the
 * batch being written is refused. It is an .example of the rule, so every commit runs it.
 */
export const REFUSED_CHUNK_STOPS_APP: AppSpec = {
  nodes: [{ parent: -1, kind: "View", style: [] }],
  edits: [],
};
