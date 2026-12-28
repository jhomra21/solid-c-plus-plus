import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a fault of the rules that compare a run with a failed batch with a run without it (nightly seed 20261228), not of the
 * engine: only the run with the failed batch read (hitTest), which lays out. Yoga keeps a size that moved by less than 0.0001 from
 * the one it has, so one more layout in between left this child a different width. Both runs now read at the same places.
 */
export const READ_ON_ONE_SIDE: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [{ key: "height", value: 0 }, { key: "absolute", value: [0, 0] }], key: "k0" },
    { parent: 0, kind: "View", style: [], key: "k1" },
    { parent: 1, kind: "View", style: [{ key: "widthPercent", value: 0.00390625 }], key: "k2" },
  ],
  edits: [{ op: "insert", a: 0, b: 0, c: 0, node: { kind: "View", style: [] }, entry: { key: "width", value: 0 }, text: "", flag: false }],
};
