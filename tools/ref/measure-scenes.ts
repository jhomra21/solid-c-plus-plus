/**
 * The reference renderer against the adapter in use (`measure.ts --scenes paint-lab`): every paint-lab scene without text is drawn by
 * scx-paint-lab --drive, which writes its pixels and its scene file, and the reference renders the scene file. A pixel over the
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
import { comparePictures } from "./compare.ts";
import { render } from "./render.ts";
import { readScene } from "./scene.ts";

import type { Adapter } from "./adapter.ts";
import type { Comparison, Picture } from "./compare.ts";
import type { RefFrame } from "./render.ts";
import type { RefScene } from "./scene.ts";

const EXECUTABLE = "scx-paint-lab";
const SCALES = [1, 1.5, 2] as const;
const OUT = join("artifacts", "ref");
const TIMEOUT_MS = 55_000;

type Asked = { readonly environment: Readonly<Record<string, string>>; readonly slug: string };

/** Throws when the run got another adapter than the one asked for. */
type Check = (adapter: Adapter) => void;

type Shot = { readonly gpu: Picture; readonly bytes: Uint8Array; readonly scene: RefScene; readonly adapter: Adapter };

async function listScenes(asked: Asked): Promise<string[]> {
  const run = await runExecutable(EXECUTABLE, ["--list-scenes"], asked.environment);

  if (run.code !== 0) throw new Error(`${EXECUTABLE} --list-scenes: exit ${run.code}: ${run.stderr}`);

  return run.stdout.split(/\r?\n/u).filter((line) => line !== "");
}

type Reply = { readonly type: string; readonly size?: readonly [number, number] };

/** One child, one snap: the pixels and the scene file of the same frame, in a directory of their own. */
async function shoot(name: string, scale: number, asked: Asked): Promise<Shot> {
  const directory = mkdtempSync(join(tmpdir(), "scx-ref-"));
  const raw = join(directory, "picture.rgba");
  const file = join(directory, "scene.bin");

  try {
    const step = `${JSON.stringify({ step: "snap", cold: true, raw, scene: file })}\n`;
    const child = Bun.spawn([binary(EXECUTABLE), "--drive", "--scene", name, "--scale", String(scale)], { stdin: Buffer.from(step), stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...asked.environment }, timeout: TIMEOUT_MS });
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

  return `draw ${draw}, box ${entry.index} ${JSON.stringify(scene.rects[entry.index])}`;
}

function worstOf(shot: Shot, frame: RefFrame, expected: Picture, result: Comparison) {
  if (result.worstAt === undefined) return undefined;
  const { x, y } = result.worstAt;

  return { x, y, expected: bytesAt(expected, x, y), actual: bytesAt(shot.gpu, x, y), owner: ownerOf(shot.scene, frame, x, y) };
}

/** Pixels the reference calls safe (section 6) that are not equal. Reported only until milestone R3. */
function safeDiffering(frame: RefFrame, expected: Picture, gpu: Picture) {
  const result = comparePictures(expected, gpu, 0, { wanted: (x, y) => frame.safe[y * expected.width + x] === 1 });

  return { safe: result.histogram.reduce((sum, count) => sum + count, 0), differ: result.over };
}

function keep(folder: string, shot: Shot, expected: Picture, finding: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "scene.bin"), shot.bytes);
  writeFileSync(join(folder, "gpu.rgba"), shot.gpu.rgba);
  writeFileSync(join(folder, "gpu.png"), encodePng(shot.gpu));
  writeFileSync(join(folder, "ref.png"), encodePng(expected));
  writeFileSync(join(folder, "finding.json"), finding);
}

function judge(name: string, scale: number, shot: Shot, asked: Asked) {
  const started = performance.now();
  const frame = render(shot.scene);
  const milliseconds = Math.round(performance.now() - started);
  const { width, height } = shot.scene;

  if (shot.gpu.width !== width || shot.gpu.height !== height || shot.gpu.rgba.length !== width * height * 4) throw new Error(`${name} x${scale}: the picture is ${shot.gpu.width}x${shot.gpu.height} and the scene ${width}x${height}`);
  const expected = { width, height, rgba: frame.rgba };
  const result = comparePictures(expected, shot.gpu, CEILING);
  const row = { scene: name, scale, pixels: width * height, maxDelta: result.maxDelta, histogram: result.histogram, over: result.over, ...safeDiffering(frame, expected, shot.gpu), milliseconds, worst: worstOf(shot, frame, expected, result), findings: frame.findings };
  const failed = row.over > 0 || frame.findings.length > 0;

  if (failed) keep(join(OUT, "findings", asked.slug, `${name}-x${scale}`), shot, expected, `${JSON.stringify(row, null, 2)}\n`);

  return { row, failed };
}

type Row = ReturnType<typeof judge>["row"];

function print(row: Row): void {
  console.log(`${row.scene} x${row.scale}: worst delta ${row.maxDelta}, pixels at 0, 1, 2, more: ${row.histogram.join(", ")}; over ${CEILING}: ${row.over}; safe pixels that differ: ${row.differ} of ${row.safe}; reference ${row.milliseconds} ms`);

  if (row.worst !== undefined) console.log(`  worst at (${row.worst.x}, ${row.worst.y}): expected ${row.worst.expected.join(",")}, actual ${row.worst.actual.join(",")}; ${row.worst.owner}`);

  for (const finding of row.findings) console.log(`  FINDING ${finding}`);
}

type Measured = { readonly rows: Row[]; readonly skipped: string[]; adapter: Adapter | undefined; failed: number };

/** Draws one scene at every scale; a scene with text is left out whole, since the reference does not draw glyphs yet. */
async function measureScene(name: string, asked: Asked, check: Check, into: Measured): Promise<void> {
  for (const scale of SCALES) {
    const shot = await shoot(name, scale, asked);

    check(shot.adapter);
    into.adapter = shot.adapter;

    if (shot.scene.glyphs.length > 0) {
      into.skipped.push(name);

      return;
    }

    const { row, failed } = judge(name, scale, shot, asked);

    print(row);
    into.rows.push(row);
    into.failed += failed ? 1 : 0;
  }
}

export async function measureScenes(set: string, asked: Asked, check: Check): Promise<void> {
  if (set !== "paint-lab") throw new Error(`--scenes knows paint-lab, not ${set}`);
  const measured: Measured = { rows: [], skipped: [], adapter: undefined, failed: 0 };

  for (const name of await listScenes(asked)) await measureScene(name, asked, check, measured);
  const { rows, skipped, adapter, failed } = measured;

  if (adapter === undefined || rows.length === 0) throw new Error("no paint-lab scene was compared with the reference");
  const file = join(OUT, "measure", `${asked.slug}-paint-lab.json`);
  const worst = Math.max(...rows.map((row) => row.maxDelta));
  const over = rows.reduce((sum, row) => sum + row.over, 0);
  const milliseconds = rows.reduce((sum, row) => sum + row.milliseconds, 0);

  mkdirSync(join(OUT, "measure"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ adapter: keyName(adapter.key), name: adapter.name, driver: adapter.driver, date: new Date().toISOString().slice(0, 10), skipped, rows }, null, 2)}\n`);
  console.log(`reference against ${keyName(adapter.key)} (${adapter.name}, ${adapter.driver}): ${rows.length} pictures, worst delta ${worst}, ${over} pixels over ${CEILING}, ${failed} pictures failed, reference ${milliseconds} ms; ${file}`);
  console.log(`left out because they have text: ${skipped.join(", ") || "none"}`);

  if (failed > 0) process.exitCode = 1;
}
