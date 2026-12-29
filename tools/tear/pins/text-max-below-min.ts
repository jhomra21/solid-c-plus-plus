import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a bug random edits found (failure E4 in tools/build/README.md): Yoga makes this text 22 wide when it is asked for its own
 * size and 192 when it is then told to be 22, and after the edit a cached measurement answered with the other one. The fix is
 * in third_party/patches/yoga-exact-cache.patch: a text with both limits is answered from an earlier layout only for the same
 * question. It is an .example of edits-equal-fresh.
 */
export const TEXT_MAX_BELOW_MIN: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [] },
    { parent: 0, kind: "View", style: [] },
    { parent: 1, kind: "Text", text: "a text wider than 22 points", style: [{ key: "minWidth", value: 192 }, { key: "maxWidth", value: 22 }] },
  ],
  edits: [{ op: "style", a: 0, b: 0, c: 0, entry: { key: "alignItems", value: "flex_start" }, flag: true }],
};
