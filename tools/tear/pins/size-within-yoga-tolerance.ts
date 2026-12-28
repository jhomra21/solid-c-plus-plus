import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug edits-equal-fresh found (nightly seed 20261229): Yoga's layout cache took two sizes within 0.0001 as equal. Inserting
 * a child 0.00006 wide widens the auto-sized root by as much, and its other child kept the width it had, 0. The fix is the patch to
 * Yoga's cache, third_party/patches/yoga-exact-cache.patch (D-67). It is an .example of the rule, so every commit runs it.
 */
export const SIZE_WITHIN_YOGA_TOLERANCE: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [{ key: "absolute", value: [-1000, 0] }], key: "k0" },
    { parent: 0, kind: "View", style: [] },
    { parent: 1, kind: "View", style: [{ key: "height", value: 0 }, { key: "clip", value: 1 }, { key: "fill", value: "#000000" }] },
  ],
  edits: [{ op: "insert", a: 0, b: 0, c: 0, node: { kind: "View", style: [{ key: "width", value: 0.000_061_035_156_25 }] }, entry: { key: "width", value: 0 }, text: "", flag: false }],
};
