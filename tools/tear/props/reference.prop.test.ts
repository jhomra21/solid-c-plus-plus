/**
 * Rule: [picture-equals-reference] over generated apps (D-64, design section 5 of plans/cpu-reference-renderer-design.md). The GPU's
 * picture of a frame must be what the CPU reference (tools/ref) computes from the same frame's draw instances: every pixel within the
 * cap of its class for the adapter, every safe pixel exact, and no finding. The other picture rules compare the engine with itself,
 * so a fault in a shader, the blend state or the read-back is the same on both of their sides.
 * The failure list is in tools/ref/README.md (rows R5 to R24 and R76 to R94).
 */
import { collect, gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";

import { keyName } from "../../ref/adapter.ts";
import { blendFor, classCapsFor, wayText } from "../../ref/caps.ts";
import { failureOf, judge, keep, problemOf } from "../../ref/judge.ts";
import { readScene } from "../../ref/scene.ts";
import { editedAppGen } from "../gen/edit-gen.ts";
import { lookAppGen } from "../gen/look-gen.ts";
import { paintAppGen } from "../gen/paint-gen.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { killStrays } from "../hosts/native.ts";
import { drawCase, probeAdapter } from "../hosts/reference.ts";
import { assertShares, failure, NATIVE_HERE, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";
import { visible } from "./visible.ts";

import type { Judged } from "../../ref/judge.ts";
import type { BoxInstance, GlyphInstance, RefScene } from "../../ref/scene.ts";
import type { AppSpec, StyleEntry } from "../gen/spec.ts";
import type { Probe } from "../hosts/reference.ts";

const RULE = "picture-equals-reference";

/** Each case is one child that draws once, so the cases are cheap enough for twice the pixel rules' number. */
registerProfile("reference", { maxRuns: 40, maxShrinkTrials: 80, slowCaseMs: null, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const SCALES = [1, 1.5, 2] as const;

const SHADOW = 1;
const GRADIENT = 2;
const CLIP = 4;

/** What the runs of this file drew; the shares are checked after the cases (rows R5, R7 and R94). */
const run = { started: 0, compared: 0, pixels: 0, safe: 0, referenceMs: 0, drawMs: 0 };

/** Shares of cases, in percent: what an instance that owns a pixel of the reference's picture shows. */
const SHARES = tallyOf([
  ["not-blank", 70],
  ["gradient", 2.5],
  ["border", 3],
  ["shadow-blur", 3],
  ["clip-radius", 3],
  ["glyph", 35],
  ["mirrored", 5],
  ["opacity", 20],
  ["fraction", 18],
  ["deep", 25],
  ["scale:1", 15],
  ["scale:1.5", 15],
  ["scale:2", 15],
]);

const SAFE_FLOOR = 75;

let probe: Promise<Probe> | undefined;

/** The key of the adapter that draws; printed once with how it is compared. */
function adapterProbe(): Promise<Probe> {
  probe ??= probeAdapter().then((found) => {
    const { key, name, driver } = found.adapter;
    const { caps, recorded } = classCapsFor(key);

    console.log(`${RULE}: ${name}, ${driver}\n${RULE}: ${wayText(key, blendFor(key))}`);
    console.log(`${RULE}: caps single ${caps.single}, composite ${caps.composite}, clear ${caps.clear}, ${recorded ? "recorded" : "no record, the ceiling for each class"} (${keyName(key)})`);

    return found;
  });

  return probe;
}

const whole = (value: number) => Number.isInteger(value);

function boxLabels({ flags, blur, clip_radius: radius, border_width: border, rect }: BoxInstance): string[] {
  const shadow = (flags & SHADOW) !== 0;

  return [
    ...((flags & GRADIENT) !== 0 ? ["gradient"] : []),
    ...(!shadow && border > 0 ? ["border"] : []),
    ...(shadow && blur > 0 ? ["shadow-blur"] : []),
    ...((flags & CLIP) !== 0 && radius > 0 ? ["clip-radius"] : []),
    ...([rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]].every(whole) ? [] : ["fraction"]),
  ];
}

function glyphLabels({ flags, clip_radius: radius, uv }: GlyphInstance): string[] {
  return ["glyph", ...((flags & CLIP) !== 0 && radius > 0 ? ["clip-radius"] : []), ...(uv[2] < 0 || uv[3] < 0 ? ["mirrored"] : [])];
}

function instanceLabels(scene: RefScene, draw: number): string[] {
  const entry = scene.order[draw];
  const instance = entry === undefined ? undefined : (entry.glyph ? scene.glyphs : scene.rects)[entry.index];

  if (entry === undefined || instance === undefined) return [];
  const dim = instance.opacity < 1 ? ["opacity"] : [];
  const box = entry.glyph ? undefined : scene.rects[entry.index];
  const glyph = entry.glyph ? scene.glyphs[entry.index] : undefined;

  return [...dim, ...(box === undefined ? [] : boxLabels(box)), ...(glyph === undefined ? [] : glyphLabels(glyph))];
}

/** The labels of one compared picture. */
function labelsOfPicture(scene: RefScene, { owners, deepest }: Judged): readonly string[] {
  const drawn = [...owners].flatMap((draw) => instanceLabels(scene, draw));

  return [...new Set([`scale:${scene.scale}`, ...(owners.size > 0 ? ["not-blank"] : []), ...(deepest >= 3 ? ["deep"] : []), ...drawn])];
}

function count(judged: Judged): void {
  run.compared += 1;
  run.pixels += judged.tally.all.pixels;
  run.safe += judged.tally.safe;
  run.referenceMs += judged.milliseconds;
}

/** The coverage shares are of the generated cases only, not of the fixed ones. */
function cover(scene: RefScene, judged: Judged): void {
  SHARES.cases += 1;

  for (const label of labelsOfPicture(scene, judged)) {
    collect(label);
    SHARES.hits.set(label, (SHARES.hits.get(label) ?? 0) + 1);
  }
}

const caseName = (spec: AppSpec, scale: number) => createHash("sha256").update(JSON.stringify([spec, scale])).digest("hex").slice(0, 12);

/** Draws one app and judges its picture; a failed one is kept so that it replays without the app or a GPU. */
async function compareWithGpu(spec: AppSpec, scale: number): Promise<{ readonly scene: RefScene; readonly judged: Judged }> {
  const found = await adapterProbe();

  run.started += 1;
  const started = performance.now();

  const drawn = await drawCase(found, spec, scale).catch((thrown: Error) => {
    throw failure(RULE, spec, `the case could not be drawn: ${thrown.message}`);
  });

  run.drawMs += performance.now() - started;
  const { blend } = blendFor(drawn.adapter.key);
  const { caps } = classCapsFor(drawn.adapter.key);
  const scene = readScene(drawn.scene);
  const judged = judge(scene, drawn.picture, blend, caps);

  count(judged);

  if (!judged.failed) return { scene, judged };
  const folder = join("artifacts", "tear", "ref", caseName(spec, scale));
  const { line, owner } = problemOf(judged, caps);
  const report = { adapter: drawn.adapter, blend, caps, scale, spec, failure: failureOf(judged) };

  keep(folder, { scene: drawn.scene, picture: drawn.picture }, judged, `${JSON.stringify(report, null, 2)}\n`);

  throw failure(RULE, spec, `${line}\nscale: ${scale}\nowner: ${owner}\nkept: ${folder}`);
}

const apps = gen.frequency<AppSpec>([
  [1, editedAppGen(SCHEMA_TABLES).map(visible)],
  [1, paintAppGen()],
  [3, lookAppGen()],
]);

/** A machine with no native build compares nothing; only Linux may have none (row R24). */
function skipped(): boolean {
  if (NATIVE_HERE) return false;

  if (process.platform !== "linux") throw new Error(`${RULE}: ${process.platform} has no native build, so nothing was compared`);

  return true;
}

propTest(
  RULE,
  { seed: SEED, timeout: TIMEOUT_MS, profile: "reference" },
  property(gen.record({ spec: apps, scale: gen.constantFrom(...SCALES) }), async ({ spec, scale }) => {
    if (skipped()) return;
    const { scene, judged } = await compareWithGpu(spec, scale);

    cover(scene, judged);
  }),
);

const entries = (style: Readonly<Record<string, StyleEntry["value"]>>): readonly StyleEntry[] => Object.entries(style).map(([key, value]) => ({ key, value }));

const at = (left: number, top: number, style: Readonly<Record<string, StyleEntry["value"]>>): readonly StyleEntry[] => entries({ positionType: "absolute", left, top, ...style });

/** Overlaps that generated apps draw rarely: translucent boxes stacked, text over a gradient, a border over a shadow, a rounded clip and mirrored text. */
const OVERLAPS: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: entries({ fill: "#101418" }) },
    { parent: 0, kind: "View", style: at(8, 8, { width: 90, height: 60, fill: "#d03030", opacity: 0.5, radius: 10 }) },
    { parent: 0, kind: "View", style: at(40, 30, { width: 90, height: 60, fill: "#30a040", opacity: 0.6 }) },
    { parent: 0, kind: "View", style: at(70, 50, { width: 90, height: 60, fill: "#3050d0", opacity: 0.35, borderWidth: 5, borderColor: "#c0a02080" }) },
    { parent: 0, kind: "View", style: at(170, 12, { width: 130, height: 70, fill: "#3050d0", gradientTo: "#d0303000", gradientAngle: 135, radius: 12, shadowY: 6, shadowBlur: 14, shadowColor: "#000000a0" }) },
    { parent: 4, kind: "Text", text: "Over a gradient", style: at(8, 20, { textColor: "#ffffffc0" }) },
    { parent: 0, kind: "View", style: at(12, 120, { width: 120, height: 60, clip: true, radius: 18, fill: "#c0a020" }) },
    { parent: 6, kind: "Text", text: "WWWWWWWWWWWW", style: at(-6, -4, { textColor: "#101418" }) },
    { parent: 0, kind: "Text", text: "Mirrored", style: at(180, 130, { textColor: "#ffffff", scaleX: -1 }) },
  ],
};

test(
  "the fixed overlaps match the reference at each scale",
  async () => {
    if (skipped()) return;

    for (const scale of SCALES) await compareWithGpu(OVERLAPS, scale);
  },
  TIMEOUT_MS,
);

function report(): void {
  const share = (100 * run.safe) / Math.max(1, run.pixels);

  console.log(`${RULE}: ${run.compared} of ${run.started} pictures compared, safe pixels ${share.toFixed(2)}%, drawing ${Math.round(run.drawMs)} ms (${Math.round(run.drawMs / Math.max(1, run.compared))} a case), reference ${Math.round(run.referenceMs)} ms (${Math.round(run.referenceMs / Math.max(1, run.compared))} a case)`);
  assertShares(RULE, SHARES);
  expect(run.compared, "every picture that was drawn was compared").toBe(run.started);

  if (SHARES.cases >= 20) expect(share, "share of safe pixels, percent").toBeGreaterThanOrEqual(SAFE_FLOOR);
}

afterAll(async () => {
  if (probe !== undefined) (await probe).close();

  if (NATIVE_HERE) report();
  else console.log(`${RULE}: SKIPPED, no native build`);
  expect(killStrays()).toEqual([]);
});
