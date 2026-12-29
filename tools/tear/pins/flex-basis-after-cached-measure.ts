import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug random edits found (failure E2 in tools/build/README.md): a parent measured with no height gives its child the
 * content size, 0, as flex basis, and keeps it when it is laid out. With Yoga's WebFlexBasis alone, which the fix of
 * stale-flex-basis.ts turns on, the edit of the margin takes that measurement from the cache and the child gets its own basis, 112.
 * The fix is the visits a node keeps, in third_party/patches/yoga-exact-cache.patch. It is an .example of edits-equal-fresh.
 */
export const FLEX_BASIS_AFTER_CACHED_MEASURE: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "View", style: [{ key: "positionType", value: "absolute" }] },
    { parent: 1, kind: "View", style: [] },
    { parent: 2, kind: "View", style: [] },
    { parent: 3, kind: "View", style: [{ key: "flexBasis", value: 112 }] },
    { parent: 2, kind: "View", style: [] },
  ],
  edits: [{ op: "style", a: 5, b: 0, c: 0, entry: { key: "margin", value: 1 }, flag: true }],
};
