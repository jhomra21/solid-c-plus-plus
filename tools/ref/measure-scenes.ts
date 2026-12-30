/**
 * The reference renderer against the adapter in use (`measure.ts --scenes paint-lab|hello|cards|all`): every scene of the set's app is
 * drawn by its --drive, which writes its pixels and its scene file, and the reference renders the scene file. A pixel over the
 * ceiling or a finding of the reference fails the run, and both pictures are kept under artifacts/ref/findings/.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runExecutable } from "../e2e/examples.ts";
import { binary } from "../e2e/js.ts";
import { encodePng } from "../e2e/png.ts";
import { keyName, readAdapter } from "./adapter.ts";
import { CEILING } from "./caps.ts";
import { addHistogram, comparePictures, compareSafe } from "./compare.ts";
import { render } from "./render.ts";
import { readScene } from "./scene.ts";

import type { Adapter } from "./adapter.ts";
import type { Comparison, Histogram, Picture } from "./compare.ts";
import type { RefFrame } from "./render.ts";
import type { RefScene } from "./scene.ts";

/** The sets `--scenes` knows, and the app that draws each. */
const APPS = new Map([["paint-lab", "scx-paint-lab"], ["hello", "scx-hello"], ["cards", "scx-cards"]]);
const SCALES = [1, 1.5, 2] as const;
const OUT = join("artifacts", "ref");
const TIMEOUT_MS = 55_000;

type Asked = { readonly environment: Readonly<Record<string, string>>; readonly slug: string };

/** Throws when the run got another adapter than the one asked for. */
type Check = (adapter: Adapter) => void;

type Shot = { readonly gpu: Picture; readonly bytes: Uint8Array; readonly scene: RefScene; readonly adapter: Adapter };

/** An app's scene, by name; without one it is drawn as it starts. */
type Target = { readonly executable: string; readonly name: string; readonly args: readonly string[] };

async function targetsOf(executable: string, asked: Asked): Promise<Target[]> {
  const run = await runExecutable(executable, ["--list-scenes"], asked.environment);

  if (run.code !== 0) throw new Error(`${executable} --list-scenes: exit ${run.code}: ${run.stderr}`);
  const names = run.stdout.split(/\r?\n/u).filter((line) => line !== "");

  if (names.length === 0) return [{ executable, name: "default", args: [] }];

  return names.map((name) => ({ executable, name, args: ["--scene", name] }));
}

type Reply = { readonly type: string; readonly size?: readonly [number, number] };

/** One child, one snap: the pixels and the scene file of the same frame, in a directory of their own. */
async function shoot({ executable, name, args }: Target, scale: number, asked: Asked): Promise<Shot> {
  const directory = mkdtempSync(join(tmpdir(), "scx-ref-"));
  const raw = join(directory, "picture.rgba");
  const file = join(directory, "scene.bin");

  try {
    const step = `${JSON.stringify({ step: "snap", cold: true, raw, scene: file })}\n`;
    const child = Bun.spawn([binary(executable), "--drive", ...args, "--scale", String(scale)], { stdin: Buffer.from(step), stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...asked.environment }, timeout: TIMEOUT_MS });
    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc); only its type and size are read.
    const replies = stdout.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Reply);
    const size = replies.find((reply) => reply.type === "snap")?.size;

    if (code !== 0 || size === undefined) throw new Error(`${name} x${scale}: exit ${code}: ${stdout} ${stderr}`);
    const bytes = new Uint8Array(readFileSync(file));
    const gpu = { width: size[0], height: size[1], rgba: new Uint8Array(readFileSync(raw)) };

    return { gpu, bytes, scene: readScene(bytes), adapter: readAdapter(stderr, asked.environment["SCX_CACHE_DIR"] ?? "") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function bytesAt(picture: Picture, x: number, y: number): number[] {
  const at = (y * picture.width + x) * 4;

  return [...picture.rgba.subarray(at, at + 4)];
}

/** The instance that last changed the pixel in the reference's picture. */
function ownerOf(scene: RefScene, frame: RefFrame, x: number, y: number): string {
  const draw = frame.owner[y * scene.width + x] ?? -1;
  const entry = scene.order[draw];

  if (entry === undefined) return "no instance: the clear color";
  const [kind, instance] = entry.glyph ? ["glyph", scene.glyphs[entry.index]] : ["box", scene.rects[entry.index]];

  return `draw ${draw}, ${kind} ${entry.index} ${JSON.stringify(instance)}`;
}

function worstOf(shot: Shot, frame: RefFrame, expected: Picture, result: Comparison) {
  if (result.worstAt === undefined) return undefined;
  const { x, y } = result.worstAt;

  return { x, y, expected: bytesAt(expected, x, y), actual: bytesAt(shot.gpu, x, y), owner: ownerOf(shot.scene, frame, x, y) };
}

function keep(folder: string, shot: Shot, expected: Picture, finding: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "scene.bin"), shot.bytes);
  writeFileSync(join(folder, "gpu.rgba"), shot.gpu.rgba);
  writeFileSync(join(folder, "gpu.png"), encodePng(shot.gpu));
  writeFileSync(join(folder, "ref.png"), encodePng(expected));
  writeFileSync(join(folder, "finding.json"), finding);
}

function judge(set: string, name: string, scale: number, shot: Shot, asked: Asked) {
  const started = performance.now();
  const frame = render(shot.scene);
  const milliseconds = Math.round(performance.now() - started);
  const { width, height } = shot.scene;

  if (shot.gpu.width !== width || shot.gpu.height !== height || shot.gpu.rgba.length !== width * height * 4) throw new Error(`${name} x${scale}: the picture is ${shot.gpu.width}x${shot.gpu.height} and the scene ${width}x${height}`);
  const expected = { width, height, rgba: frame.rgba };
  const result = comparePictures(expected, shot.gpu, CEILING);
  const ownedByGlyph = (x: number, y: number) => shot.scene.order[frame.owner[y * width + x] ?? -1]?.glyph === true;
  const glyphHistogram = comparePictures(expected, shot.gpu, CEILING, { wanted: ownedByGlyph }).histogram;
  const glyphPixels = glyphHistogram.reduce((total, pixels) => total + pixels, 0);
  // Safe pixels that differ are reported only, until milestone R3.
  const row = { set, scene: name, scale, pixels: width * height, glyphPixels, glyphHistogram, maxDelta: result.maxDelta, histogram: result.histogram, over: result.over, ...compareSafe(frame.safe, expected, shot.gpu), milliseconds, worst: worstOf(shot, frame, expected, result), findings: frame.findings };
  const failed = row.over > 0 || frame.findings.length > 0;

  if (failed) keep(join(OUT, "findings", asked.slug, `${set}-${name}-x${scale}`), shot, expected, `${JSON.stringify(row, null, 2)}\n`);

  return { row, failed };
}

type Row = ReturnType<typeof judge>["row"];

function print(row: Row): void {
  console.log(`${row.set} ${row.scene} x${row.scale}: ${row.glyphPixels} glyph pixels, worst delta ${row.maxDelta}, pixels at 0, 1, 2, more: ${row.histogram.join(", ")}; over ${CEILING}: ${row.over}; safe pixels that differ: ${row.differ} of ${row.safe}; reference ${row.milliseconds} ms`);

  if (row.worst !== undefined) console.log(`  worst at (${row.worst.x}, ${row.worst.y}): expected ${row.worst.expected.join(",")}, actual ${row.worst.actual.join(",")}; ${row.worst.owner}`);

  for (const finding of row.findings) console.log(`  FINDING ${finding}`);
}

type Measured = { readonly rows: Row[]; adapter: Adapter | undefined; failed: number };

/** Draws one scene at every scale. */
async function measureScene(set: string, target: Target, asked: Asked, check: Check, into: Measured): Promise<void> {
  for (const scale of SCALES) {
    const shot = await shoot(target, scale, asked);

    check(shot.adapter);
    into.adapter = shot.adapter;
    const { row, failed } = judge(set, target.name, scale, shot, asked);

    print(row);
    into.rows.push(row);
    into.failed += failed ? 1 : 0;
  }
}

function appsOf(asked: string): (readonly [string, string])[] {
  const apps = [...APPS].filter(([set]) => asked === "all" || set === asked);

  if (apps.length === 0) throw new Error(`--scenes knows ${[...APPS.keys()].join(", ")} and all, not ${asked}`);

  return apps;
}

export async function measureScenes(sets: string, asked: Asked, check: Check): Promise<void> {
  const measured: Measured = { rows: [], adapter: undefined, failed: 0 };

  for (const [set, executable] of appsOf(sets)) {
    for (const target of await targetsOf(executable, asked)) await measureScene(set, target, asked, check, measured);
  }

  const { rows, adapter, failed } = measured;

  if (adapter === undefined || rows.length === 0) throw new Error(`no scene of ${sets} was compared with the reference`);
  const file = join(OUT, "measure", `${asked.slug}-${sets}.json`);
  const worst = Math.max(...rows.map((row) => row.maxDelta));
  const histogram: Histogram = [0, 0, 0, 0];
  const glyphHistogram: Histogram = [0, 0, 0, 0];

  for (const row of rows) {
    addHistogram(histogram, row.histogram);
    addHistogram(glyphHistogram, row.glyphHistogram);
  }

  const sum = (value: (row: Row) => number) => rows.reduce((total, row) => total + value(row), 0);
  const glyphPixels = sum((row) => row.glyphPixels);
  const milliseconds = rows.map((row) => row.milliseconds);

  mkdirSync(join(OUT, "measure"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ adapter: keyName(adapter.key), name: adapter.name, driver: adapter.driver, date: new Date().toISOString().slice(0, 10), rows }, null, 2)}\n`);
  console.log(`reference against ${keyName(adapter.key)} (${adapter.name}, ${adapter.driver}): ${rows.length} pictures, worst delta ${worst}, pixels at 0, 1, 2, more: ${histogram.join(", ")}; ${sum((row) => row.over)} over ${CEILING}; safe pixels that differ: ${sum((row) => row.differ)} of ${sum((row) => row.safe)}; ${glyphPixels} glyph pixels (at 0, 1, 2, more: ${glyphHistogram.join(", ")}); ${failed} pictures failed; reference ${Math.min(...milliseconds)} to ${Math.max(...milliseconds)} ms a picture, ${sum((row) => row.milliseconds)} ms in all; ${file}`);

  if (glyphPixels === 0) throw new Error(`no pixel of ${sets} is a glyph's, so no text was compared`);

  if (failed > 0) process.exitCode = 1;
}
