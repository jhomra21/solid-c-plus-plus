import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug random edits found (failure E1 in tools/build/README.md): Yoga kept the flex basis of an earlier layout. The only
 * flexible child of a parent of definite height gets the basis 0, and the next layout, where the parent takes its height from the
 * child, used that 0 instead of 132. The fix is Yoga's WebFlexBasis, turned on in engine/tree/src/layout.cc. It is an
 * .example of edits-equal-fresh.
 */
export const STALE_FLEX_BASIS: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "View", style: [] },
    { parent: 1, kind: "View", style: [{ key: "flexGrow", value: 1 }, { key: "flexShrink", value: 1 }, { key: "flexBasis", value: 132 }] },
  ],
  edits: [{ op: "style", a: 0, b: 0, c: 0, entry: { key: "gap", value: 1 }, flag: true }],
};
