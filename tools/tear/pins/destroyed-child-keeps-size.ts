import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug tear T2 found in engine/tree/src/layout.cc: a node that was destroyed kept its Yoga node in the Yoga parent, so an
 * auto-sized parent kept the size of the removed child (420 x 16.9 instead of 0) until something else made it lay out again. The
 * app: a View with a View with a Text, and an edit that removes the Text. WebAssembly never showed it (it lays out once, after all
 * the edits); the native hosts and scx-gen did. It is an .example of edits-equal-fresh, so every commit runs it.
 */
export const DESTROYED_CHILD_KEEPS_SIZE: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "View", style: [] },
    { parent: 1, kind: "Text", style: [], text: "hello" },
  ],
  edits: [{ op: "remove", a: 1, b: 0, c: 0 }],
};
