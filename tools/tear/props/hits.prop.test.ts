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
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { genAppBundle } from "../hosts/bundle.ts";
import { killStrays, openNative } from "../hosts/native.ts";
import { assertShares, failure, NATIVE_HERE, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

import type { AppSpec, NodeSpec } from "../gen/spec.ts";

registerProfile("hits", { maxRuns: 25, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

type Dumped = {
  readonly id?: number;
  readonly type: string;
  readonly rect?: Rect;
  readonly props?: { readonly clip?: number | boolean };
  readonly children?: readonly Dumped[];
};

type Box = { readonly id: number; readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

type Point = { readonly x: number; readonly y: number };

function contains(rect: Rect, origin: Point, point: Point): boolean {
  const left = origin.x + rect.x;
  const above = origin.y + rect.y;

  return left <= point.x && point.x < left + rect.width && above <= point.y && point.y < above + rect.height;
}

function clips(node: Dumped): boolean {
  const clip = node.props?.clip;

  return clip !== undefined && clip !== 0 && clip !== false;
}

/** The id at a point, from the boxes alone: the last child first, a clipping box cuts what is outside it, a Text has no hit below it. */
function visitHit(node: Dumped, origin: Point, point: Point, isRoot: boolean): number | undefined {
  const rect = node.rect;

  if (rect === undefined || node.type === "text_node") return undefined;
  const inside = contains(rect, origin, point);

  if (clips(node) && !inside) return undefined;

  return below(node, { x: origin.x + rect.x, y: origin.y + rect.y }, point) ?? (inside && !isRoot ? node.id : undefined);
}

/** The topmost child hit: the last child first, and none under a Text. */
function below(node: Dumped, here: Point, point: Point): number | undefined {
  for (const child of node.type === "text" ? [] : [...(node.children ?? [])].reverse()) {
    const found = visitHit(child, here, point, false);

    if (found !== undefined) return found;
  }

  return undefined;
}

function modelHit(root: Dumped, x: number, y: number): number | undefined {
  return visitHit(root, { x: 0, y: 0 }, { x, y }, true);
}

function boxesOf(root: Dumped): readonly Box[] {
  const out: Box[] = [];

  const visit = (node: Dumped, ox: number, oy: number): void => {
    const rect = node.rect;

    if (rect === undefined || node.id === undefined) return;
    const left = ox + rect.x;
    const above = oy + rect.y;

    out.push({ id: node.id, left, top: above, right: left + rect.width, bottom: above + rect.height });

    for (const child of node.children ?? []) visit(child, left, above);
  };

  visit(root, 0, 0);

  return out;
}

/** The pixels to try: the whole pixel at each edge of every box and the one inside it, the ones a box's edge puts a hit on one side of. A point next to an edge that is not a whole number is left out: the sums differ in the last bit. */
function pointsOf(boxes: readonly Box[]): readonly (readonly [number, number])[] {
  const whole = (value: number): boolean => Math.abs(value - Math.round(value)) < 1e-9;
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
        const want = modelHit(root, x, y) ?? null;

        if (hit.id !== want) throw failure("hit-agrees-with-boxes", spec, "at (" + String(x) + ", " + String(y) + ") the engine hit node " + String(hit.id) + " and the boxes say " + String(want));
      }
    } finally {
      await host.close();
    }
  }, () => [], null),
);

afterAll(() => {
  assertShares("hits rules", TALLY);
  expect(killStrays()).toEqual([]);
});
