import type { Queued } from "./batch-loses-earlier.ts";

/**
 * Pin of a bug dropped-batch-keeps-earlier found (nightly seed 20270101): on the native host a flush or a drop with a committed batch
 * waiting applied it and also laid out. The run whose last batch fails so had one layout more than the run without it, and Yoga, which
 * keeps a size that moved by less than 0.0001, left the `widthPercent` child 0 wide in one and 0.0000824 wide in the other. The fix:
 * a flush and a drop only apply (engine/js-host HostBridge). It is an .example of the rule, so every commit runs it.
 */
export const FLUSH_LAYS_OUT: Queued = {
  spec: {
    nodes: [
      {
        parent: -1,
        kind: "View",
        style: [
          { key: "width", value: 0 },
          { key: "font", value: { size: 1, weight: 1, lineHeight: 0 } },
          { key: "width", value: 0 },
        ],
        key: "k0",
      },
      {
        parent: 0,
        kind: "View",
        style: [
          { key: "width", value: 0 },
          { key: "width", value: 0 },
          { key: "translate", value: [-1000, -1000] },
        ],
      },
      { parent: 1, kind: "View", style: [{ key: "translate", value: [-1000, -1000] }], key: "k1" },
      { parent: 0, kind: "View", style: [{ key: "widthPercent", value: 0.0000019073486328125 }], key: "k2" },
    ],
    edits: [
      { op: "insert", a: 3, b: 0, c: 0, node: { kind: "View", style: [], key: "k3" }, entry: { key: "border", value: [0, "#000000"] }, text: "", flag: false },
      { op: "insert", a: 0, b: 0, c: 0, node: { kind: "View", style: [], key: "k4" }, entry: { key: "width", value: 0 }, text: "", flag: false },
      { op: "swap", a: 2, b: 0, c: 0, node: { kind: "View", style: [] }, entry: { key: "width", value: 0 }, text: "", flag: false },
    ],
  },
  last: "fails",
  read: "none",
};
