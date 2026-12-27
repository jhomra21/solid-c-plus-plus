import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a failure the first nightly run found (2026-12-23, hit-agrees-with-boxes, a dated seed): a box whose right edge is 50 plus
 * 9.3e-10. The rule's `whole()` took that edge for a whole number (it allowed 1e-9), so it tried the pixel at 50 and the boxes
 * (doubles) put it inside the child; the engine adds in float32, where 50 + 9.3e-10 is exactly 50, so the pixel is outside. Not an
 * engine bug: the rule's point filter now counts an edge as whole only when it is whole. It is an example of hit-agrees-with-boxes.
 */
export const HIT_EDGE_AT_TINY_OFFSET: AppSpec = {
  nodes: [
    {
      parent: -1,
      kind: "View",
      style: [
        { key: "width", value: 30 },
        { key: "height", value: 16 },
        { key: "width", value: 0 },
        { key: "absolute", value: [-1000, -1000] },
        { key: "absolute", value: [9.313225746154785e-10, 0] },
      ],
    },
    {
      parent: 0,
      kind: "View",
      style: [
        { key: "width", value: 50 },
        { key: "height", value: 28 },
      ],
    },
  ],
};
