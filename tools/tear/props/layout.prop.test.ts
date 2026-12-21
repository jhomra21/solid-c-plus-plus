/**
 * Rules: [paint-props-move-nothing] and [absolute-is-independent] over generated apps and edits (D-63, T2). The failure list is the T2
 * table of tools/tear/README.md, written before this file's code. The rows this file proves:
 *
 * 17. paint-props-move-nothing compares nothing. [paint-props-from-schema]
 * 18. absolute-is-independent moves a node it may move. [absolute-out-of-flow]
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

import type { AppSpec, NodeSpec, StyleEntry } from "../gen/spec.ts";
import type { Options } from "../hosts/native.ts";

registerProfile("layout", { maxRuns: 25, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

type Dumped = { readonly type: string; readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }; readonly children?: readonly Dumped[] };

/** Every box of the dump in tree order, as "type x y w h" (ids are not in it: the apps compared have different nodes). */
function boxes(tree: string): readonly string[] {
  const out: string[] = [];

  const visit = (node: Dumped): void => {
    if (node.rect !== undefined) out.push(node.type + " " + [node.rect.x, node.rect.y, node.rect.width, node.rect.height].join(" "));

    for (const child of node.children ?? []) visit(child);
  };

  // SAFETY: the dump is the tree JSON of engine/tree/src/dump.cc.
  visit(JSON.parse(tree) as Dumped);

  return out;
}

async function boxesOf(spec: AppSpec, options: Options = {}): Promise<readonly string[]> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const host = await openNative(backend, await genAppBundle(), spec, options);

  try {
    return boxes(await host.tree());
  } finally {
    await host.close();
  }
}

function firstDifference(a: readonly string[], b: readonly string[]): string | undefined {
  if (a.length !== b.length) return String(a.length) + " boxes against " + String(b.length);
  const at = a.findIndex((box, index) => box !== b[index]);

  return at < 0 ? undefined : "box " + String(at) + " is " + (a[at] ?? "") + " against " + (b[at] ?? "");
}

const PAINT: readonly StyleEntry[] = [
  { key: "opacity", value: 0.5 },
  { key: "fill", value: "#ff0000" },
  { key: "radius", value: 6 },
  { key: "borderColor", value: "#00ff00" },
];

const TALLY = tallyOf([
  ["primitive:Text", 20],
  ["style:clip", 5],
  ]);

/** Paint props change no box: the same app with a paint prop set on every node has the same rects. */
propTest(
  "paint-props-move-nothing",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "layout" },
  over(appGen(SCHEMA_TABLES), TALLY, async (spec) => {
    if (!NATIVE_HERE) return;
    const painted: AppSpec = { nodes: spec.nodes.map((node): NodeSpec => ({ ...node, style: [...node.style, ...PAINT] })) };
    const problem = firstDifference(await boxesOf(spec), await boxesOf(painted));

    if (problem !== undefined) throw failure("paint-props-move-nothing", spec, "setting opacity, fill, radius and borderColor on every node moved a box: " + problem);
  }, () => [], null),
);

/** An absolute node, put first under the root, with every index after it moved up one. */
function withAbsolute(spec: AppSpec): AppSpec {
  const absolute: NodeSpec = { parent: 0, kind: "View", style: [{ key: "positionType", value: "absolute" }, { key: "left", value: 7 }, { key: "top", value: 5 }, { key: "width", value: 60 }, { key: "height", value: 40 }] };
  const moved = spec.nodes.slice(1).map((node): NodeSpec => ({ ...node, parent: node.parent === 0 ? 0 : node.parent + 1 }));

  return { nodes: [spec.nodes[0] ?? absolute, absolute, ...moved] };
}

/** An absolute node is out of the flow, and the scale and the op buffer are not layout: no other box moves. */
propTest(
  "absolute-is-independent",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "layout" },
  over(appGen(SCHEMA_TABLES), TALLY, async (spec) => {
    if (!NATIVE_HERE) return;
    const plain = await boxesOf(spec);
    const extra = await boxesOf(withAbsolute(spec));
    // The absolute node is the first child of the root: the third box of the dump (the host root is the first), and a leaf.
    const problem = firstDifference(plain, [...extra.slice(0, 2), ...extra.slice(3)]);

    if (problem !== undefined) throw failure("absolute-is-independent", spec, "an absolute first child of the root moved another box: " + problem);
    const scaled = firstDifference(plain, await boxesOf(spec, { scale: 2 }));

    if (scaled !== undefined) throw failure("absolute-is-independent", spec, "--scale 2 moved a box: " + scaled);
    const small = firstDifference(plain, await boxesOf(spec, { opWords: 1024 }));

    if (small !== undefined) throw failure("absolute-is-independent", spec, "--op-words 1024 moved a box: " + small);
  }, () => [], null),
);

afterAll(() => {
  assertShares("layout rules", TALLY);
  expect(killStrays()).toEqual([]);
});
