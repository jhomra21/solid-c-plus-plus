import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a fault of the rule dropped-batch-applies-nothing (nightly seed 20261228), not of the engine: its later write was `width` on
 * the root, and `size` written after `width` wins, so the app had nothing to send and nothing was refused. The later write is now a
 * prop that no shorthand or other prop overrides (LATER_WRITE in hosts/queued.ts).
 */
export const LATER_WRITE_OVERRIDDEN: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [{ key: "width", value: 0 }, { key: "size", value: [0, 0] }] },
    { parent: 0, kind: "Text", style: [], text: "y".repeat(600) },
    { parent: 0, kind: "Text", style: [], text: "y".repeat(600) },
    { parent: 0, kind: "Text", style: [], text: "x".repeat(1025) },
  ],
};
