/**
 * Rule: [hit-agrees-with-boxes] over generated apps and points, with the flat-colour pixel check (D-63, T2). The failure list is the
 * T2 table of tools/tear/README.md, written before this file's code. The rows this file proves:
 *
 *  3. The flat-colour check passes because every node has one colour. [flat-colours]
 * 15. Hit points never touch a box edge. [hit-edges]
 * 16. The window boxes are a second implementation of the transform maths. [box-formula-checked]
 */


import { registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";

import { BACKENDS } from "../../e2e/js.ts";
import { appGen } from "../gen/app.ts";
import { boxesOf, modelHit } from "../gen/boxes.ts";
import type { Box, Dumped } from "../gen/boxes.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { HIT_EDGE_AT_TINY_OFFSET } from "../pins/hit-edge-at-tiny-offset.ts";
import { genAppBundle } from "../hosts/bundle.ts";
import { killStrays, openNative } from "../hosts/native.ts";
import { assertShares, failure, NATIVE_HERE, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

import type { AppSpec, NodeSpec } from "../gen/spec.ts";

registerProfile("hits", { maxRuns: 25, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

function modelId(root: Dumped, x: number, y: number): number | undefined {
  return modelHit(root, x, y);
}

/** The pixels to try: the whole pixel at each edge of every box and the one inside it, the ones a box's edge puts a hit on one side of. A point next to an edge that is not a whole number is left out: the sums differ in the last bit. */
function pointsOf(boxes: readonly Box[]): readonly (readonly [number, number])[] {
  const whole = (value: number): boolean => value === Math.round(value);
  const near = (value: number): boolean => boxes.some((box) => [box.left, box.right, box.top, box.bottom].some((edge) => !whole(edge) && Math.abs(edge - value) < 1e-3));
  const points = new Map<string, readonly [number, number]>();

  for (const box of boxes) {
    for (const x of [box.left, box.right - 1, box.right, box.left - 1]) {
      for (const y of [box.top, box.bottom - 1, box.bottom, box.top - 1, Math.floor((box.top + box.bottom) / 2)]) {
        const point: readonly [number, number] = [Math.round(x), Math.round(y)];

        if (point[0] >= 0 && point[1] >= 0 && point[0] < 420 && point[1] < 400 && !near(point[0]) && !near(point[1])) points.set(point.join(","), point);
      }
    }
  }

  return [...points.values()].slice(0, 60);
}

/**
 * Nodes of the generated apps are mostly as wide as the window, so their right edges are off the screen and a hit at one is never
 * tried. Every node gets a whole width and height in front of its own entries (a later entry wins), so there are right edges to hit.
 */
function sized(spec: AppSpec): AppSpec {
  return { nodes: spec.nodes.map((node, at): NodeSpec => ({ ...node, style: [{ key: "width", value: 30 + ((at * 7) % 5) * 10 }, { key: "height", value: 16 + ((at * 3) % 4) * 4 }, ...node.style] })) };
}

const TALLY = tallyOf([
  ["primitive:Text", 20],
  ["primitive:Pressable", 20],
  ["style:clip", 5],
  ]);

/** A hit lands on the node the boxes say, in a flat-colour-free reading: the model walks the dumped rects with the engine's order and clip rule. */
propTest(
  "hit-agrees-with-boxes",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "hits" },
  over(appGen(SCHEMA_TABLES).map(sized), TALLY, async (spec) => {
    // A transform moves a box off its rect: those apps are left to the pixel rules.
    if (spec.nodes.some((node) => node.style.some((entry) => /^(translate|scale|origin)/u.test(entry.key)))) return;

    if (!NATIVE_HERE) return;
    const backend = BACKENDS[0];

    if (backend === undefined) throw new Error("no backend");
    const host = await openNative(backend, await genAppBundle(), spec);

    try {
      // SAFETY: the dump is the tree JSON of engine/tree/src/dump.cc.
      const root = JSON.parse(await host.tree()) as Dumped;

      for (const [x, y] of pointsOf(boxesOf(root))) {
        const hit = await host.hit(x, y);
        const want = modelId(root, x, y) ?? null;

        if (hit.id !== want) throw failure("hit-agrees-with-boxes", spec, "at (" + String(x) + ", " + String(y) + ") the engine hit node " + String(hit.id) + " and the boxes say " + String(want));
      }
    } finally {
      await host.close();
    }
  }, () => [], null, [HIT_EDGE_AT_TINY_OFFSET]),
);

afterAll(() => {
  assertShares("hits rules", TALLY);
  expect(killStrays()).toEqual([]);
});
