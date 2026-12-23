import { g } from "@anomaly/tear/mbt";

import { DELAYS, HANDLERS } from "./input-spec.ts";

import type { Gen } from "@anomaly/tear/mbt";
import type { Kind, RawNode } from "./input-spec.ts";

/** The raw nodes of an input app (gen/input-spec.ts turns them into a valid app); the mount action of a model carries them. */
const RAW_NODE: Gen<RawNode> = g.object({
  parent: g.int(0, 6),
  kind: g.frequency<Kind>([3, g.constant("View")], [7, g.constant("Pressable")], [1, g.constant("Text")]),
  w: g.int(0, 6),
  h: g.int(0, 5),
  abs: g.frequency<readonly [number, number] | null>([3, g.constant(null)], [2, g.tuple(g.int(0, 8), g.int(0, 8))]),
  handler: g.element(HANDLERS),
  delay: g.element(DELAYS),
});

/** 1 to 7 raw nodes under the fixed root; the mount action carries them. */
export const RAW_NODES: Gen<readonly RawNode[]> = g.array(RAW_NODE, { minLen: 1, maxLen: 7 });

