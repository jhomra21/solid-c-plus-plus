/**
 * Rules: [paint-props-move-nothing], [absolute-is-independent] and [rewrap-equals-fresh] over generated apps and edits (D-63, T2). The failure list is the T2
 * table of tools/tear/README.md, written before this file's code. The rows this file proves:
 *
 * 17. paint-props-move-nothing compares nothing. [paint-props-from-schema]
 * 18. absolute-is-independent moves a node it may move. [absolute-out-of-flow]
 *
 * rewrap-equals-fresh is rule:wrap-fits of plans/phase-3-design.md, M2, for a text in a tree. It proves nothing when no text has more than
 * one line or no change of width changes the lines, so both are counted at the end.
 */


import { gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";

import { BACKENDS } from "../../e2e/js.ts";
import { appGen } from "../gen/app.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { genAppBundle } from "../hosts/bundle.ts";
import { killStrays, nextEdit, openNative } from "../hosts/native.ts";
import { assertShares, failure, NATIVE_HERE, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

import type { AppSpec, NodeSpec, StyleEntry } from "../gen/spec.ts";
import type { Backend } from "../../e2e/js.ts";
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

const wrapped = { cases: 0, broken: 0, changed: 0 };

/** A text in a box of its own. With a least width past that of the box, Yoga measures it at one width and places it at another. */
const WRAPPED = gen.record({
  words: gen.array(gen.int({ min: 1, max: 6 }), { minLength: 3, maxLength: 7 }),
  minWidth: gen.int({ min: 0, max: 180 }),
  flexDirection: gen.constantFrom("row", "column"),
  alignItems: gen.constantFrom("flex_start", "stretch"),
});

type Wrapped = { readonly words: readonly number[]; readonly minWidth: number; readonly flexDirection: string; readonly alignItems: string };

const wrappedNodes = (texts: readonly Wrapped[], width: number): NodeSpec[] => [
  { parent: -1, kind: "View", style: [] },
  { parent: 0, kind: "View", style: [{ key: "positionType", value: "absolute" }, { key: "width", value: width }] },
  ...texts.flatMap(({ words, minWidth, flexDirection, alignItems }, at): NodeSpec[] => [
    { parent: 1, kind: "View", style: [{ key: "flexDirection", value: flexDirection }, { key: "alignItems", value: alignItems }] },
    { parent: 2 + (2 * at), kind: "Text", text: words.map((length) => "m".repeat(length)).join(" "), style: [{ key: "fontSize", value: 16 }, { key: "lineHeight", value: 20 }, { key: "minWidth", value: minWidth }] },
  ]),
];

/** The boxes after each edit of one app. */
async function boxesAfterEdits(backend: Backend, spec: AppSpec, edits: number): Promise<(readonly string[])[]> {
  const host = await openNative(backend, await genAppBundle(), spec);
  const after: (readonly string[])[] = [];

  try {
    for (let edit = 0; edit < edits; edit += 1) {
      await nextEdit(host);
      after.push(boxes(await host.tree()));
    }
  } finally {
    await host.close();
  }

  return after;
}

/** Counts what the case can prove. */
function tallyWrapped(trees: readonly (readonly string[])[]): void {
  wrapped.cases += 1;
  wrapped.broken += trees.flat().some((box) => /^text .* [4-9]\d$/u.test(box)) ? 1 : 0;
  wrapped.changed += trees.length > 1 && trees[0]?.join() !== trees[1]?.join() ? 1 : 0;
}

/** Texts that wrap, in a box that gets one width after another, are where they are in a fresh tree of the last width. */
propTest(
  "rewrap-equals-fresh",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "layout" },
  property(gen.record({ texts: gen.array(WRAPPED, { minLength: 1, maxLength: 12 }), widths: gen.array(gen.int({ min: 10, max: 300 }), { minLength: 2, maxLength: 4 }) }), async ({ texts, widths }) => {
    const backend = BACKENDS[0];
    const [first, ...later] = widths;

    if (!NATIVE_HERE || backend === undefined || first === undefined) return;

    const spec: AppSpec = { nodes: wrappedNodes(texts, first), edits: later.map((width) => ({ op: "style", a: 1, b: 0, c: 0, entry: { key: "width", value: width }, flag: true })) };
    const edited = await boxesAfterEdits(backend, spec, later.length);
    const fresh = await Promise.all(later.map((width) => boxesOf({ nodes: wrappedNodes(texts, width) })));

    tallyWrapped(fresh);

    for (const [at, width] of later.entries()) {
      const problem = firstDifference(edited[at] ?? [], fresh[at] ?? []);

      if (problem !== undefined) throw failure("rewrap-equals-fresh", spec, `after the change to ${width} wide, against a fresh tree of that width: ${problem}`);
    }
  }),
);

afterAll(() => {
  console.log(`rewrap-equals-fresh: ${wrapped.broken} of ${wrapped.cases} cases had a text of several lines, ${wrapped.changed} other boxes at another width`);

  if (wrapped.cases >= 20) expect(Math.min(wrapped.broken, wrapped.changed) / wrapped.cases).toBeGreaterThanOrEqual(0.3);
  assertShares("layout rules", TALLY);
  expect(killStrays()).toEqual([]);
});
