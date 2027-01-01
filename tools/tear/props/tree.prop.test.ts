/**
 * Rule: [instances-match-tree] over generated apps. The instances paint emits for a frame must be what the tree dump and the device
 * scale say they are (tools/ref/tree-model.ts). The picture rules take the instances as given, so a wrong number in one passes them.
 * The failure list is in tools/ref/README.md (rows R95 to R118).
 */
import { collect, gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readScene } from "../../ref/scene.ts";
import { againstTree } from "../../ref/tree-check.ts";
import { editedAppGen } from "../gen/edit-gen.ts";
import { lookAppGen } from "../gen/look-gen.ts";
import { paintAppGen } from "../gen/paint-gen.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { killStrays } from "../hosts/native.ts";
import { PIXEL_VIEWPORT } from "../hosts/pixels.ts";
import { drawTree } from "../hosts/tree.ts";
import { SMALL_TEXT_PAST_ITS_BOX } from "../pins/small-text-past-its-box.ts";
import { TEXT_WITH_NO_SIZE } from "../pins/text-with-no-size.ts";
import { assertShares, failure, NATIVE_HERE, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";
import { visible } from "./visible.ts";

import type { RefScene } from "../../ref/scene.ts";
import type { Matched } from "../../ref/tree-match.ts";
import type { AppSpec, NodeSpec, StyleEntry } from "../gen/spec.ts";
import type { Frame } from "../hosts/tree.ts";

const RULE = "instances-match-tree";

registerProfile("tree-instances", { maxRuns: 40, maxShrinkTrials: 80, slowCaseMs: null, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const SCALES = [1, 1.5, 2] as const;

const run = { started: 0, compared: 0, boxes: 0, shadows: 0, glyphs: 0 };

/** Each is far below the lowest share of six seeds (tools/ref/README.md): at 40 cases an honest seed can be far off the long-run share. */
const SHARES = tallyOf([["box", 85], ["shadow", 2], ["glyph", 15], ["text_input", 2], ["scale:1", 10], ["scale:1.5", 5], ["scale:2", 10]]);

function keep(spec: AppSpec, scale: number, { tree, scene }: Frame): string {
  const folder = join("artifacts", "tear", "tree", createHash("sha256").update(JSON.stringify([spec, scale])).digest("hex").slice(0, 12));

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "tree.json"), tree);
  writeFileSync(join(folder, "scene.bin"), scene);

  return folder;
}

function sameWindow(scene: RefScene, scale: number): void {
  const want = [scale, PIXEL_VIEWPORT.width * scale, PIXEL_VIEWPORT.height * scale].join(" ");
  const got = [scene.scale, scene.width, scene.height].join(" ");

  if (want !== got) throw new Error(`the scene header's scale and viewport must be ${want}, is ${got}`);
}

async function compare(spec: AppSpec, scale: number): Promise<Matched> {
  run.started += 1;
  let frame: Frame | undefined;
  let matched: Matched;

  try {
    frame = await drawTree(spec, scale);
    const scene = readScene(frame.scene);

    sameWindow(scene, scale);
    matched = againstTree(frame.tree, scene);
  } catch (thrown) {
    const kept = frame === undefined ? "" : `\nfiles: ${keep(spec, scale, frame)}`;

    throw failure(RULE, spec, `the case could not be compared: ${thrown instanceof Error ? thrown.message : String(thrown)}\nscale: ${scale}${kept}`);
  }

  run.compared += 1;
  run.boxes += matched.boxes;
  run.shadows += matched.shadows;
  run.glyphs += matched.glyphs;

  if (matched.problem === undefined) return matched;
  const folder = keep(spec, scale, frame);
  throw failure(RULE, spec, `${matched.problem}\nscale: ${scale}\nkept: ${folder}`);
}

function cover(spec: AppSpec, scale: number, { boxes, shadows, glyphs }: Matched): void {
  SHARES.cases += 1;
  const input = spec.nodes.some((node) => node.kind === "TextInput");

  for (const label of [`scale:${scale}`, ...(input ? ["text_input"] : []), ...(boxes > 0 ? ["box"] : []), ...(shadows > 0 ? ["shadow"] : []), ...(glyphs > 0 ? ["glyph"] : [])]) {
    collect(label);
    SHARES.hits.set(label, (SHARES.hits.get(label) ?? 0) + 1);
  }
}

/** The shared generators mirror texts only and stretch nothing, so no generated box would show what a scale does to its paint. */
const stretched = gen
  .record({ spec: lookAppGen(), scaleX: gen.constantFrom(-1, -2, 2), scaleY: gen.constantFrom(1, -1, 3) })
  .map(({ spec, scaleX, scaleY }): AppSpec => ({
    nodes: spec.nodes.map((node) => (node.parent < 0 || node.kind !== "View" ? node : { ...node, style: [...node.style, { key: "scaleX", value: scaleX }, { key: "scaleY", value: scaleY }] })),
  }));

/** A rounded clip wholly inside another of a different radius, which the shared generators seldom draw. */
const nested = gen
  .record({ outer: gen.constantFrom(8, 16, 24), inner: gen.constantFrom(0, 4, 12), left: gen.int({ min: 0, max: 80 }), top: gen.int({ min: 0, max: 60 }) })
  .map(({ outer, inner, left, top }): AppSpec => ({
    nodes: [
      { parent: -1, kind: "View", style: [{ key: "fill", value: "#101418" }] },
      { parent: 0, kind: "View", style: [{ key: "width", value: 160 }, { key: "height", value: 120 }, { key: "fill", value: "#c0a020" }, { key: "clip", value: true }, { key: "radius", value: outer }] },
      { parent: 1, kind: "View", style: [{ key: "positionType", value: "absolute" }, { key: "left", value: left }, { key: "top", value: top }, { key: "width", value: 60 }, { key: "height", value: 40 }, { key: "fill", value: "#3050d0" }, { key: "clip", value: true }, { key: "radius", value: inner }] },
      { parent: 2, kind: "View", style: [{ key: "width", value: 30 }, { key: "height", value: 30 }, { key: "fill", value: "#d03030" }] },
    ],
  }));

/** The shared generators seldom give a text_input a look: here a look app's first box is one, alone, so a failure is already small. */
const input = lookAppGen().map(({ nodes }): AppSpec => {
  const root = nodes.slice(0, 1);
  const box = nodes.find((node) => node.parent >= 0 && node.kind === "View");

  return { nodes: box === undefined ? root : [...root, { ...box, parent: 0, kind: "TextInput" }] };
});

const apps = gen.frequency<AppSpec>([
  [1, editedAppGen(SCHEMA_TABLES).map(visible)],
  [1, paintAppGen()],
  [3, lookAppGen()],
  [2, stretched],
  [1, nested],
  [2, input],
]);

/** A machine with no native build compares nothing; only Linux may have none. */
function skipped(): boolean {
  if (NATIVE_HERE) return false;

  if (process.platform !== "linux") throw new Error(`${RULE}: ${process.platform} has no native build, so nothing was compared`);

  return true;
}

const generated = property(gen.record({ spec: apps, scale: gen.constantFrom(...SCALES) }), async ({ spec, scale }) => {
  if (skipped()) return;
  cover(spec, scale, await compare(spec, scale));
});

/** A plant has to be found by a generated app, so a plant run leaves the pins out. */
const pinned = Bun.env["SCX_PLANT_BUG"] === undefined ? generated.example([{ spec: TEXT_WITH_NO_SIZE, scale: 1 }]).example([{ spec: SMALL_TEXT_PAST_ITS_BOX, scale: 1 }]) : generated;

propTest(RULE, { seed: SEED, timeout: TIMEOUT_MS, profile: "tree-instances" }, pinned);

const entries = (style: Readonly<Record<string, StyleEntry["value"]>>): readonly StyleEntry[] => Object.entries(style).map(([key, value]) => ({ key, value }));

const at = (left: number, top: number, style: Readonly<Record<string, StyleEntry["value"]>>): readonly StyleEntry[] => entries({ positionType: "absolute", left, top, ...style });

/** The apps' nodes after a dark root, which is node 0. */
function onDark(...nodes: readonly NodeSpec[]): AppSpec {
  return { nodes: [{ parent: -1, kind: "View", style: entries({ fill: "#101418" }) }, ...nodes] };
}

/** States the generators seldom make, each one a rule of the model: one app each, so a failure names one of them. */
const FIXED = {
  "an odd gradient angle": onDark({ parent: 0, kind: "View", style: at(20, 20, { width: 120, height: 60, fill: "#3050d0", gradientTo: "#d03030", gradientAngle: 30, gradientFromStop: 0.25 }) }),
  "a mirrored shadow": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 100, height: 60, fill: "#30a040", radiusTopLeft: 16, shadowX: 8, shadowY: 4, shadowBlur: 6, shadowColor: "#000000a0", scaleX: -1 }) }),
  "a fill level with a border, a shadow and a clip": onDark(
    { parent: 0, kind: "View", style: at(40, 40, { width: 100, height: 80, fill: "#30a040", gradientTo: "#3050d0", radius: 12, fillLevel: 0.25, borderWidth: 14, borderColor: "#c0a020", shadowX: 5, shadowBlur: 8, shadowColor: "#000000a0", clip: true }) },
    { parent: 1, kind: "View", style: at(4, 4, { width: 30, height: 30, fill: "#d03030" }) },
  ),
  "a fill level of 0 with a shadow": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 100, height: 60, fill: "#30a040", fillLevel: 0, shadowSpread: 6, shadowColor: "#000000a0" }) }),
  "gradientTo without fill": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 100, height: 60, gradientTo: "#d03030", borderWidth: 2, borderColor: "#c0a020" }) }),
  "a border wider than half the box": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 30, height: 20, fill: "#30a040", borderWidth: 40, borderColor: "#c0a020" }) }),
  "a border color with alpha 0": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 100, height: 60, fill: "#30a040", borderWidth: 6, borderColor: "#c0a02000" }) }),
  "a pill under an uneven scale, drawn and as a clip": onDark(
    { parent: 0, kind: "View", style: at(80, 80, { width: 60, height: 30, fill: "#30a040", radius: 9999, scaleY: 3, clip: true }) },
    { parent: 1, kind: "View", style: at(0, 0, { width: 20, height: 10, fill: "#d03030" }) },
  ),
  "a spread larger than the radius": onDark({ parent: 0, kind: "View", style: at(60, 60, { width: 100, height: 60, fill: "#30a040", radius: 4, shadowSpread: 10, shadowBlur: 8, shadowColor: "#000000a0" }) }),
  "a negative spread with one rounded corner": onDark({ parent: 0, kind: "View", style: at(40, 40, { width: 80, height: 40, fill: "#30a040", radiusTopLeft: 40, shadowY: 20, shadowSpread: -6, shadowColor: "#000000a0" }) }),
  "a blur above the sigma cap": onDark({ parent: 0, kind: "View", style: at(100, 60, { width: 80, height: 40, fill: "#30a040", shadowBlur: 1000, shadowColor: "#000000", scale: 1.5 }) }),
  "an odd angle under an uneven scale, also mirrored": onDark(
    { parent: 0, kind: "View", style: at(60, 20, { width: 60, height: 60, fill: "#3050d0", gradientTo: "#d03030", gradientAngle: 30, scaleX: 2 }) },
    { parent: 0, kind: "View", style: at(60, 110, { width: 60, height: 60, fill: "#3050d0", gradientTo: "#d03030", gradientAngle: 30, scaleX: -2 }) },
  ),
  "an inner clip inside the outer one, sharing an edge": onDark(
    { parent: 0, kind: "View", style: at(20, 20, { width: 120, height: 80, fill: "#c0a020", clip: true, radius: 18 }) },
    { parent: 1, kind: "View", style: at(0, 20, { width: 60, height: 40, fill: "#3050d0", clip: true, radius: 4 }) },
    { parent: 2, kind: "View", style: at(0, 0, { width: 30, height: 30, fill: "#d03030" }) },
  ),
  "an inner clip that crosses the outer one": onDark(
    { parent: 0, kind: "View", style: at(20, 20, { width: 120, height: 80, fill: "#c0a020", clip: true, radius: 18 }) },
    { parent: 1, kind: "View", style: at(40, 30, { width: 120, height: 80, fill: "#3050d0", clip: true, radius: 6 }) },
    { parent: 2, kind: "Text", text: "Clipped twice", style: at(4, 4, { textColor: "#ffffff" }) },
  ),
  "a text_input with a border, a gradient, a shadow and a clip": onDark({
    parent: 0,
    kind: "TextInput",
    style: at(40, 40, { width: 120, height: 40, fill: "#30a040", gradientTo: "#3050d0", radius: 10, borderWidth: 3, borderColor: "#c0a020", shadowY: 4, shadowBlur: 8, shadowColor: "#000000a0", clip: true, placeholderColor: "#ff0000", caretColor: "#00ff00" }),
    props: entries({ value: "typed", placeholder: "Search", multiline: 1, autoFocus: 1 }),
  }),
  "a level meter": onDark({ parent: 0, kind: "View", style: at(20, 20, { width: 16, height: 120, fill: "#30a040", radius: 6, fillLevel: 0.4, opacity: 0.8 }) }),
} satisfies Record<string, AppSpec>;

test(
  "the fixed apps' instances match their trees at each scale",
  async () => {
    if (skipped()) return;
    const seen = { boxes: 0, shadows: 0, glyphs: 0 };

    for (const app of Object.values(FIXED)) {
      for (const scale of SCALES) {
        const { boxes, shadows, glyphs } = await compare(app, scale);

        seen.boxes += boxes;
        seen.shadows += shadows;
        seen.glyphs += glyphs;
      }
    }

    // A comparison of nothing passes.
    expect(Math.min(seen.boxes, seen.shadows, seen.glyphs)).toBeGreaterThan(0);
  },
  TIMEOUT_MS,
);

function report(): void {
  console.log(`${RULE}: ${run.compared} of ${run.started} frames compared: ${run.boxes} boxes, ${run.shadows} shadows, ${run.glyphs} glyphs`);
  assertShares(RULE, SHARES);
  expect(run.compared, "every frame that was drawn was compared").toBe(run.started);

  // A replayed token or a filtered run is a handful of cases, which need not hold all three kinds.
  if (SHARES.cases >= 20) expect(Math.min(run.boxes, run.shadows, run.glyphs), "boxes, shadows and glyphs were all compared").toBeGreaterThan(0);
}

afterAll(() => {
  if (NATIVE_HERE) report();
  else console.log(`${RULE}: SKIPPED, no native build`);
  expect(killStrays()).toEqual([]);
});
