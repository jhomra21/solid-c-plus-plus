/**
 * Measures what one adapter draws against the checked-in goldens and against another machine's pictures of a generated corpus
 * (D-64, tools/ref/README.md). Build first: it runs the executables of the default debug preset (SCX_PRESET picks another).
 *
 *   bun tools/ref/measure.ts [--backend d3d11|d3d12] [--warp] [--apps 2000] [--jobs 8] [--write file] [--against file] [--goldens]
 *   bun tools/ref/measure.ts [--backend d3d11|d3d12] [--warp] --scenes paint-lab|hello|cards|all
 *   bun tools/ref/measure.ts [--backend d3d11|d3d12] [--warp] --apps 2000 --reference [--jobs 8]
 *
 * --scenes compares this adapter with the CPU reference renderer instead (measure-scenes.ts), --reference the corpus apps
 * (measure-reference.ts).
 * --write keeps this adapter's pictures in one file; --against compares them with such a file (the app count is the file's);
 * --goldens draws every golden scene and compares it with its checked-in picture, with the adapter's cap of caps.json. Reports
 * and findings go to artifacts/ref/. The exit code is 1 when a golden is over the cap or a corpus picture over the ceiling.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { CASES, goldenPath, PAINT_CASES, snapArguments } from "../e2e/golden-cases.ts";
import { loadPng, runExecutable } from "../e2e/examples.ts";
import { encodePng } from "../e2e/png.ts";
import { keyName, readAdapter } from "./adapter.ts";
import { assertAsked, blank, corpusSpecs, drawEach, OUT, resolvedHash, SEED, target } from "./apps.ts";
import { capFor, CEILING } from "./caps.ts";
import { addHistogram, comparePictures } from "./compare.ts";
import { assertSameCorpus, decodeCorpus, encodeCorpus, sha256 } from "./corpus.ts";
import { measureReference } from "./measure-reference.ts";
import { measureScenes } from "./measure-scenes.ts";

import type { AppSpec } from "../tear/gen/spec.ts";
import type { Adapter } from "./adapter.ts";
import type { Drawn, Target } from "./apps.ts";
import type { Comparison, Histogram, Picture } from "./compare.ts";
import type { Corpus } from "./corpus.ts";

/** Everything that decides what a generated app looks like. A change to one of them makes another corpus. */
const SOURCES = ["engine", "packages", "schema", "assets", "deps.lock.json", "tools/tear/app", "tools/tear/gen"];

/** What a finding says drew it. */
type Source = { readonly golden: string } | { readonly seed: number; readonly app: number; readonly scale: number; readonly spec: AppSpec | undefined };

/** What a corpus report says besides the numbers. */
type Run = { readonly against: string; readonly seed: number; readonly apps: number; readonly blanks: number; readonly seconds: number };

function git(args: readonly string[]): string {
  const run = Bun.spawnSync(["git", ...args]);

  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.toString()}`);

  return run.stdout.toString();
}

function sourcesHash(): string {
  const dirty = git(["status", "--porcelain", "--", ...SOURCES]).trim();

  if (dirty !== "") throw new Error(`the drawing sources have changes that are not committed, so the corpus would have no name:\n${dirty}`);

  return sha256(git(["ls-files", "-s", "--", ...SOURCES]));
}

type Finding = { readonly name: string; readonly pixel: { readonly x: number; readonly y: number } | undefined; readonly theirs: number[]; readonly ours: number[]; readonly delta: number; readonly over: number };

type Summary = { readonly cap: number; readonly pictures: number; readonly pixels: number; readonly maxDelta: number; readonly histogram: Histogram; readonly worst: Readonly<Record<string, number>>; readonly findings: readonly Finding[] };

type Tally = { cap: number; pixels: number; maxDelta: number; pictures: number; readonly histogram: Histogram; readonly worst: Record<string, number>; readonly findings: Finding[] };

function emptyTally(cap: number): Tally {
  return { cap, pixels: 0, maxDelta: 0, pictures: 0, histogram: [0, 0, 0, 0], worst: {}, findings: [] };
}

function bytesAt(picture: Picture, at: { readonly x: number; readonly y: number } | undefined): number[] {
  if (at === undefined) return [];
  const offset = (at.y * picture.width + at.x) * 4;

  return [...picture.rgba.subarray(offset, offset + 4)];
}

/** Adds one pair of pictures; a pixel over the tally's cap is a finding, kept with both pictures and what drew them. */
function add(tally: Tally, name: string, theirs: Picture, ours: Picture, directory: string, source: Source): void {
  if (theirs.width !== ours.width || theirs.height !== ours.height) throw new Error(`${name}: ${theirs.width}x${theirs.height} there and ${ours.width}x${ours.height} here`);
  const result: Comparison = comparePictures(theirs, ours, tally.cap);

  tally.pictures += 1;
  tally.pixels += theirs.width * theirs.height;
  tally.maxDelta = Math.max(tally.maxDelta, result.maxDelta);
  addHistogram(tally.histogram, result.histogram);

  if (result.maxDelta > 0) tally.worst[name] = result.maxDelta;

  if (result.over === 0) return;
  const finding = { name, pixel: result.worstAt, theirs: bytesAt(theirs, result.worstAt), ours: bytesAt(ours, result.worstAt), delta: result.maxDelta, over: result.over };

  tally.findings.push(finding);
  const folder = join(directory, name.replaceAll(/[^\w.-]/gu, "_"));

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "theirs.png"), encodePng(theirs));
  writeFileSync(join(folder, "ours.png"), encodePng(ours));
  writeFileSync(join(folder, "finding.json"), JSON.stringify({ ...finding, source }, null, 2) + "\n");
}

async function measureGoldens(asked: Target): Promise<{ summary: Summary; adapter: Adapter }> {
  const directory = mkdtempSync(join(tmpdir(), "scx-goldens-"));
  const tally = emptyTally(CEILING);
  let adapter: Adapter | undefined;

  try {
    for (const entry of [...CASES, ...PAINT_CASES]) {
      const name = `${entry.directory}/${entry.scene ?? "scene"}-x${entry.scale}`;
      const png = join(directory, name.replaceAll("/", "_") + ".png");
      const run = await runExecutable(entry.executable, snapArguments(entry, png), asked.environment);

      if (run.code !== 0) throw new Error(`${name}: exit ${run.code}: ${run.stderr}`);
      adapter = readAdapter(run.stderr, asked.environment["SCX_CACHE_DIR"] ?? "");
      assertAsked(asked, adapter);
      const { cap, measured } = capFor(adapter.key);

      if (!measured && tally.pictures === 0) console.log(`no cap row for ${keyName(adapter.key)} (${adapter.name}); using the ceiling ${cap}`);
      tally.cap = cap;
      add(tally, name, loadPng(goldenPath(entry)), loadPng(png), join(OUT, "findings", asked.slug), { golden: goldenPath(entry) });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  if (adapter === undefined) throw new Error("no golden cases");

  return { summary: tally, adapter };
}

function compareCorpus(theirs: Corpus, ours: readonly Drawn[], specs: readonly AppSpec[], slug: string): Summary {
  const tally = emptyTally(CEILING);

  theirs.apps.forEach((app, at) => {
    const mine = ours[at];

    if (mine === undefined) throw new Error(`app ${at} was not drawn`);
    add(tally, `app-${at}`, app.picture, mine.picture, join(OUT, "findings", slug), { seed: SEED, app: at, scale: app.scale, spec: specs[at] });
  });

  return tally;
}

function report(slug: string, what: string, adapter: Adapter, summary: Summary, run?: Run): void {
  const file = join(OUT, "measure", `${slug}-${what}.json`);

  mkdirSync(join(OUT, "measure"), { recursive: true });
  writeFileSync(file, JSON.stringify({ adapter: keyName(adapter.key), name: adapter.name, driver: adapter.driver, date: new Date().toISOString().slice(0, 10), ...run, ...summary }, null, 2) + "\n");
  console.log(`${what} on ${keyName(adapter.key)} (${adapter.name}, ${adapter.driver}): ${summary.pictures} pictures, worst delta ${summary.maxDelta}, pixels at 0, 1, 2, more: ${summary.histogram.join(", ")}; ${Object.keys(summary.worst).length} pictures differ, ${summary.findings.length} over the cap of ${summary.cap}; ${file}`);

  for (const finding of summary.findings) console.log(`FINDING ${JSON.stringify(finding)}`);

  if (summary.findings.length > 0) process.exitCode = 1;
}

async function measureCorpus(asked: Target, options: { readonly apps: number; readonly jobs: number; readonly write: string | undefined; readonly against: string | undefined }): Promise<void> {
  const theirs = options.against === undefined ? undefined : decodeCorpus(readFileSync(options.against));
  const count = theirs?.apps.length ?? options.apps;
  const sources = sourcesHash();
  const specs = corpusSpecs(count);

  if (theirs !== undefined) assertSameCorpus(theirs, { sources, specs: specs.map(resolvedHash) });
  const started = performance.now();
  const drawn: Drawn[] = Array.from({ length: specs.length });

  const adapter = await drawEach(specs, asked, { jobs: options.jobs, withScene: false }, (at, app) => {
    drawn[at] = app;
  });

  const seconds = Math.round((performance.now() - started) / 1000);
  const blanks = drawn.filter((app) => blank(app.picture)).length;

  console.log(`${count} apps in ${seconds} s with ${options.jobs} at a time; ${blanks} blank pictures`);

  if (blanks * 2 >= count) throw new Error("half of the corpus is blank");

  if (options.write !== undefined) {
    const file = encodeCorpus({ seed: SEED, sources, commit: git(["rev-parse", "HEAD"]).trim(), adapter: `${keyName(adapter.key)} ${adapter.name}, ${adapter.driver}`, date: new Date().toISOString().slice(0, 10), apps: drawn });

    mkdirSync(join(options.write, ".."), { recursive: true });
    writeFileSync(options.write, file);
    console.log(`wrote ${options.write}: ${count} apps, ${(file.length / 1_000_000).toFixed(2)} MB, SHA-256 ${sha256(file)}`);
  }

  if (theirs !== undefined) report(asked.slug, "corpus", adapter, compareCorpus(theirs, drawn, specs, asked.slug), { against: theirs.adapter, seed: SEED, apps: count, blanks, seconds });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { backend: { type: "string" }, warp: { type: "boolean", default: false }, apps: { type: "string", default: "2000" }, jobs: { type: "string", default: "8" }, write: { type: "string" }, against: { type: "string" }, goldens: { type: "boolean", default: false }, scenes: { type: "string" }, reference: { type: "boolean", default: false } },
  });

  const asked = target(values.backend, values.warp);
  const apps = Number(values.apps);
  const jobs = Number(values.jobs);

  if (!Number.isInteger(apps) || apps < 1 || !Number.isInteger(jobs) || jobs < 1) throw new Error("--apps and --jobs are whole numbers above 0");

  if (values.scenes !== undefined) await measureScenes(values.scenes, asked);

  if (values.reference) await measureReference(asked, apps, jobs);

  if (values.goldens) {
    const { summary, adapter } = await measureGoldens(asked);

    report(asked.slug, "goldens", adapter, summary);
  }

  if (values.write !== undefined || values.against !== undefined) await measureCorpus(asked, { apps, jobs, write: values.write, against: values.against });
}

await main();
