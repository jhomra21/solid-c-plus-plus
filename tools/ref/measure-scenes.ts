/**
 * The reference renderer against the adapter in use (`measure.ts --scenes paint-lab|hello|cards|all`): every scene of the set's app is
 * drawn by its --drive, which writes its pixels and its scene file, and the reference renders the scene file. A picture that fails
 * (judge.ts) fails the run, and both pictures are kept under artifacts/ref/findings/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { keyName } from "./adapter.ts";
import { APPS, assertAsked, OUT, SCALES, scenesOf, shoot } from "./apps.ts";
import { blendFor, CEILING, wayText } from "./caps.ts";
import { addHistogram } from "./compare.ts";
import { addOtherwise, addTally, emptyTally, failureOf, groupText, judge, keep, otherText, otherThan, printTally, safeText, tallyJson } from "./judge.ts";
import { readScene } from "./scene.ts";

import type { Adapter } from "./adapter.ts";
import type { NamedScene, Target } from "./apps.ts";
import type { Histogram } from "./compare.ts";
import type { Group, Judged, Otherwise, Tally } from "./judge.ts";

type Row = { readonly set: string; readonly scene: string; readonly scale: number; readonly judged: Judged };

/** The glyph pixels of a tally, clipped or not. */
function glyphsOf({ kinds }: Tally): Group {
  const groups = ["glyph", "glyph clipped"].flatMap((name) => kinds.get(name) ?? []);
  const histogram: Histogram = [0, 0, 0, 0];

  for (const group of groups) addHistogram(histogram, group.histogram);

  return { pixels: groups.reduce((sum, group) => sum + group.pixels, 0), maxDelta: Math.max(0, ...groups.map((group) => group.maxDelta)), histogram };
}

function print({ set, scene, scale, judged }: Row): void {
  const { tally, over, worst, findings, milliseconds } = judged;

  console.log(`${set} ${scene} x${scale}: ${glyphsOf(tally).pixels} glyph pixels, worst delta ${tally.all.maxDelta}, pixels at 0, 1, 2, more: ${tally.all.histogram.join(", ")}; over ${CEILING}: ${over}; safe pixels that differ: ${tally.differ} of ${tally.safe}; reference ${milliseconds} ms`);

  if (worst !== undefined) console.log(`  worst at (${worst.x}, ${worst.y}): expected ${worst.expected.join(",")}, actual ${worst.actual.join(",")}; ${worst.owner}`);

  if (judged.firstUnsafe !== undefined) console.log(`  FINDING safe pixel differs: ${JSON.stringify(judged.firstUnsafe)}`);

  for (const finding of findings) console.log(`  FINDING ${finding}`);
}

type Measured = { readonly rows: Row[]; readonly otherwise: Otherwise; adapter: Adapter | undefined };

/** Draws one scene at every scale. */
async function measureScene(set: string, named: NamedScene, asked: Target, into: Measured): Promise<void> {
  for (const scale of SCALES) {
    const shot = await shoot(named, scale, asked);

    assertAsked(asked, shot.adapter);
    into.adapter = shot.adapter;
    const drawn = readScene(shot.scene);
    const { blend } = blendFor(shot.adapter.key);
    const judged = judge(drawn, shot.picture, blend);

    addOtherwise(into.otherwise, drawn, shot.picture, blend);
    const row = { set, scene: named.name, scale, judged };

    if (judged.failed) keep(join(OUT, "findings", asked.slug, `${set}-${named.name}-x${scale}`), { scene: shot.scene, picture: shot.picture }, judged, `${JSON.stringify({ set, scene: named.name, scale, ...failureOf(judged) }, null, 2)}\n`);
    print(row);
    into.rows.push(row);
  }
}

function appsOf(asked: string): (readonly [string, string])[] {
  const apps = [...APPS].filter(([set]) => asked === "all" || set === asked);

  if (apps.length === 0) throw new Error(`--scenes knows ${[...APPS.keys()].join(", ")} and all, not ${asked}`);

  return apps;
}

export async function measureScenes(sets: string, asked: Target): Promise<void> {
  const measured: Measured = { rows: [], otherwise: { over: 0, safeDiffer: 0, failed: 0 }, adapter: undefined };

  for (const [set, executable] of appsOf(sets)) {
    for (const named of await scenesOf(executable, asked)) await measureScene(set, named, asked, measured);
  }

  const { rows, otherwise, adapter } = measured;

  if (adapter === undefined || rows.length === 0) throw new Error(`no scene of ${sets} was compared with the reference`);
  const file = join(OUT, "measure", `${asked.slug}-${sets}.json`);
  const way = blendFor(adapter.key);
  const total = emptyTally();

  for (const row of rows) addTally(total, row.judged.tally);
  const glyphs = glyphsOf(total);
  const milliseconds = rows.map((row) => row.judged.milliseconds);
  const failed = rows.filter((row) => row.judged.failed).length;
  const pictures = rows.map(({ set, scene, scale, judged }) => ({ set, scene, scale, ...tallyJson(judged.tally), ...failureOf(judged) }));

  mkdirSync(join(OUT, "measure"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ adapter: keyName(adapter.key), name: adapter.name, driver: adapter.driver, date: new Date().toISOString().slice(0, 10), ...way, total: tallyJson(total), otherBlend: { blend: otherThan(way.blend), ...otherwise }, rows: pictures }, null, 2)}\n`);
  console.log(`reference against ${keyName(adapter.key)} (${adapter.name}, ${adapter.driver}): ${rows.length} pictures, ${groupText(total.all)}; ${rows.reduce((sum, row) => sum + row.judged.over, 0)} over ${CEILING}; ${safeText(total)}; glyphs: ${groupText(glyphs)}; ${failed} pictures failed; reference ${Math.min(...milliseconds)} to ${Math.max(...milliseconds)} ms a picture, ${milliseconds.reduce((sum, value) => sum + value, 0)} ms in all; ${file}`);
  printTally(total);
  console.log(wayText(adapter.key, way));
  console.log(otherText(way.blend, otherwise, "pictures"));

  if (glyphs.pixels === 0) throw new Error(`no pixel of ${sets} is a glyph's, so no text was compared`);

  if (failed > 0) process.exitCode = 1;
}
