import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug random edits found (failure E3 in tools/build/README.md): a row measured before it is laid out took its height, 79
 * instead of 89, from the position an earlier layout gave the text in its first item. The fix is the visits a node keeps, in
 * third_party/patches/yoga-exact-cache.patch. It is an .example of edits-equal-fresh.
 */
export const BASELINE_OF_EARLIER_LAYOUT: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "View", style: [] },
    { parent: 1, kind: "View", style: [] },
    { parent: 1, kind: "View", style: [{ key: "height", value: 69 }, { key: "alignSelf", value: "baseline" }] },
    { parent: 2, kind: "Text", text: "a", style: [{ key: "margin", value: 10 }] },
  ],
  edits: [{ op: "style", a: 1, b: 0, c: 0, entry: { key: "flexDirection", value: "row" }, flag: true }],
};
