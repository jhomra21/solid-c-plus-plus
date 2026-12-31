/**
 * The generated corpus against the CPU reference renderer on the adapter in use (`measure.ts --apps N --reference`): each app's
 * picture and the scene file of the same frame come from one child. A picture that fails (judge.ts) keeps its spec, scene file and
 * both pictures under artifacts/ref/findings/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { keyName } from "./adapter.ts";
import { blank, corpusSpecs, drawEach, OUT, SEED } from "./apps.ts";
import { blendFor, wayText } from "./caps.ts";
import { addOtherwise, addTally, emptyTally, failureOf, groupText, judge, keep, otherText, otherThan, printTally, safeText, tallyJson } from "./judge.ts";
import { readScene } from "./scene.ts";

import type { AppSpec } from "../tear/gen/spec.ts";
import type { Drawn, Target } from "./apps.ts";
import type { Otherwise, Tally } from "./judge.ts";

type Totals = { readonly tally: Tally; readonly otherwise: Otherwise; readonly failures: string[]; pictures: number; blanks: number; milliseconds: number };

function take(totals: Totals, asked: Target, at: number, app: Drawn, spec: AppSpec | undefined): void {
  if (app.scene === undefined) throw new Error(`app ${at} has no scene file`);
  const scene = readScene(app.scene);
  const { blend } = blendFor(app.adapter.key);
  const judged = judge(scene, app.picture, blend);

  addOtherwise(totals.otherwise, scene, app.picture, blend);
  totals.pictures += 1;
  totals.blanks += blank(app.picture) ? 1 : 0;
  totals.milliseconds += judged.milliseconds;
  addTally(totals.tally, judged.tally);

  if (!judged.failed) return;
  const report = { seed: SEED, app: at, scale: app.scale, ...failureOf(judged), spec };
  const name = `reference-app-${at}`;

  totals.failures.push(name);
  keep(join(OUT, "findings", asked.slug, name), { scene: app.scene, picture: app.picture }, judged, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`FINDING ${name}: ${judged.over} over, ${judged.tally.differ} safe pixels differ, ${judged.findings.length} findings of the reference; ${JSON.stringify(judged.firstOver ?? judged.firstUnsafe ?? judged.findings[0])}`);
}

export async function measureReference(asked: Target, apps: number, jobs: number): Promise<void> {
  const specs = corpusSpecs(apps);
  const totals: Totals = { tally: emptyTally(), otherwise: { over: 0, safeDiffer: 0, failed: 0 }, failures: [], pictures: 0, blanks: 0, milliseconds: 0 };
  const started = performance.now();
  const adapter = await drawEach(specs, asked, { jobs, withScene: true }, (at, app) => take(totals, asked, at, app, specs[at]));
  const seconds = Math.round((performance.now() - started) / 1000);
  const { tally, otherwise, failures, pictures, blanks, milliseconds } = totals;

  if (pictures !== apps) throw new Error(`${pictures} of ${apps} apps were compared`);

  if (blanks * 2 >= apps) throw new Error("half of the corpus is blank");

  if (tally.safe === 0) throw new Error("no pixel of the corpus is safe, so the safe-pixel rule compared nothing");
  const file = join(OUT, "measure", `${asked.slug}-reference.json`);
  const way = blendFor(adapter.key);

  mkdirSync(join(OUT, "measure"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ adapter: keyName(adapter.key), name: adapter.name, driver: adapter.driver, date: new Date().toISOString().slice(0, 10), seed: SEED, apps: pictures, blanks, seconds, ...way, ...tallyJson(tally), failures, otherBlend: { blend: otherThan(way.blend), ...otherwise } }, null, 2)}\n`);
  console.log(`reference against ${keyName(adapter.key)} (${adapter.name}, ${adapter.driver}): ${pictures} apps in ${seconds} s with ${jobs} at a time (${blanks} blank; reference ${milliseconds} ms in all); ${groupText(tally.all)}; ${safeText(tally)}; ${failures.length} apps failed; ${file}`);
  printTally(tally);
  console.log(wayText(adapter.key, way));
  console.log(otherText(way.blend, otherwise, "apps"));

  if (failures.length > 0) process.exitCode = 1;
}
