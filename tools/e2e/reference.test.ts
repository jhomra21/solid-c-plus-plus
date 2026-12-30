/**
 * The reference renderer against the GPU where the glyph atlas changes (rows R13, R14 and R55 to R57 of tools/ref/README.md). Each
 * case drives fixtures/reference/atlas.tsx: a snap, scxApp.change() for new letters, and a second snap, each with its scene file.
 * The pictures, the reference's and the scenes stay under artifacts/e2e/reference/ with report.json.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { CEILING } from "../ref/caps.ts";
import { comparePictures, compareSafe } from "../ref/compare.ts";
import { render } from "../ref/render.ts";
import { readScene } from "../ref/scene.ts";

import { binary, DEFAULT_BACKEND } from "./js.ts";
import { encodePng } from "./png.ts";

import type { Picture } from "../ref/compare.ts";
import type { GlyphInstance, RefScene } from "../ref/scene.ts";

const DIRECTORY = join("artifacts", "e2e", "reference");
const BUNDLE = join(DIRECTORY, "atlas.js");
const TIMEOUT_MS = 60_000;

/** Holds the first line's six letters with either set of the second line's, but not all three sets. */
const SMALL_ATLAS = 112;

/** The glyphs of the line that stays, which the fixture draws first. */
const STAYS = 6;

type Frame = { readonly gpu: Picture; readonly scene: RefScene };

/** The two frames of one run, with the files of each in `directory`. */
async function run(name: string, args: readonly string[]): Promise<readonly [Frame, Frame]> {
  const directory = join(DIRECTORY, name);
  const paths = (frame: string) => ({ scene: join(directory, `${frame}.scene.bin`), raw: join(directory, `${frame}.rgba`) });
  const snap = (frame: string) => JSON.stringify({ step: "snap", ...paths(frame) });

  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const input = `${[snap("before"), JSON.stringify({ step: "call", fn: "scxApp.change" }), snap("after")].join("\n")}\n`;
  const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", "--bundle", BUNDLE, "--size", "320x140", ...args], { stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1" }, timeout: TIMEOUT_MS });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  expect(code, `${out}${err}`).toBe(0);

  const frame = (label: string): Frame => {
    const scene = readScene(new Uint8Array(readFileSync(paths(label).scene)));

    return { scene, gpu: { width: scene.width, height: scene.height, rgba: new Uint8Array(readFileSync(paths(label).raw)) } };
  };

  return [frame("before"), frame("after")];
}

/** The reference's picture of a frame against the GPU's, kept as two PNGs and a line of the report. */
function judge(name: string, { gpu, scene }: Frame) {
  const reference = render(scene);
  const expected = { width: scene.width, height: scene.height, rgba: reference.rgba };
  const result = comparePictures(expected, gpu, CEILING);
  const safe = compareSafe(reference.safe, expected, gpu);
  const glyphPixels = reference.owner.filter((draw) => scene.order[draw]?.glyph === true).length;
  const report = { frame: name, findings: reference.findings, maxDelta: result.maxDelta, histogram: result.histogram, over: result.over, safe: safe.safe, safeDiffering: safe.differ, glyphPixels, atlasVersion: scene.atlas.version };

  writeFileSync(join(DIRECTORY, `${name}.gpu.png`), encodePng(gpu));
  writeFileSync(join(DIRECTORY, `${name}.ref.png`), encodePng(expected));
  writeFileSync(join(DIRECTORY, `${name}.report.json`), `${JSON.stringify(report, null, 2)}\n`);

  return report;
}

const matching = { findings: [], over: 0, safeDiffering: 0 };

/** The atlas texel a glyph's uv starts at, and the bytes of its texels row by row. */
function texels({ uv, rect }: GlyphInstance, { atlas }: RefScene) {
  const [x, y] = [Math.round(uv[0] * atlas.side), Math.round(uv[1] * atlas.side)];
  const [width, height] = [rect[2], rect[3]];
  const rows = Array.from({ length: height }, (_, row) => [...atlas.pixels.subarray((y + row) * atlas.side + x, (y + row) * atlas.side + x + width)]);

  return { x, y, rows };
}

/** Where and what each glyph draws, whatever place it has in its atlas. */
const drawnGlyphs = (scene: RefScene) => scene.glyphs.map((glyph) => ({ rect: glyph.rect, color: glyph.color, rows: texels(glyph, scene).rows }));

describe("the reference where the atlas changes", () => {
  beforeAll(async () => {
    mkdirSync(DIRECTORY, { recursive: true });
    await bundleApp(join("tools", "e2e", "fixtures", "reference", "atlas.tsx"), BUNDLE);
  }, TIMEOUT_MS);

  test("[atlas-now] [atlas-changed] each frame's scene carries the atlas its picture was drawn with", async () => {
    const [before, after] = await run("grown", []);
    const reports = [judge("grown-before", before), judge("grown-after", after)];

    for (const report of reports) {
      expect(report).toMatchObject(matching);
      expect(report.glyphPixels).toBeGreaterThan(500);
    }

    // The second frame's letters were added to the atlas between the two, so the first atlas would draw another picture.
    expect(after.scene.atlas.version).toBeGreaterThan(before.scene.atlas.version);
    const stale = render({ ...after.scene, atlas: before.scene.atlas });

    expect(comparePictures({ ...after.gpu, rgba: stale.rgba }, after.gpu, CEILING).over).toBeGreaterThan(100);
  }, TIMEOUT_MS);

  test("[atlas-reset] [reset-happened] [stale-uv] an atlas reset while the frame is painted leaves no uv of the old one in the scene", async () => {
    const [before, after] = await run("reset", ["--atlas-side", String(SMALL_ATLAS)]);
    const [, roomy] = await run("roomy", []);

    for (const report of [judge("reset-before", before), judge("reset-after", after)]) {
      expect(report).toMatchObject(matching);
      expect(report.glyphPixels).toBeGreaterThan(500);
    }

    expect(after.scene.atlas.side).toBe(SMALL_ATLAS);
    // A new letter sits where the first frame had another: the atlas only appends until it is emptied.
    const first = texels(before.scene.glyphs[0]!, before.scene);
    const reused = after.scene.glyphs.slice(STAYS).map((glyph) => texels(glyph, after.scene)).find((slot) => slot.x === first.x && slot.y === first.y);

    expect(reused).toBeDefined();
    expect(reused?.rows).not.toEqual(first.rows);
    // The GPU reads the same uv as the reference, so only the letters themselves show a stale one.
    expect(drawnGlyphs(after.scene)).toEqual(drawnGlyphs(roomy.scene));
    expect(comparePictures(after.gpu, roomy.gpu, 0).over).toBe(0);
  }, TIMEOUT_MS);
});
