/**
 * The reference renderer against the GPU where the glyph atlas changes (rows R13, R14 and R55 to R57 of tools/ref/README.md). Each
 * case drives fixtures/reference/atlas.tsx: a snap, scxApp.change() for new letters, and a second snap, each with its scene file.
 * The reference blends as tools/ref/caps.json records for the adapter that drew the run.
 * The pictures, the reference's and the scenes stay under artifacts/e2e/reference/ with report.json.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { readAdapter } from "../ref/adapter.ts";
import { blendFor, CEILING, classCapsFor } from "../ref/caps.ts";
import { comparePictures, compareSafe } from "../ref/compare.ts";
import { judge as judgePicture, keep, kindOf } from "../ref/judge.ts";
import { render } from "../ref/render.ts";
import { readScene } from "../ref/scene.ts";
import { BLUE, box, CLIP, GRADIENT, RED, sceneOf, WHITE } from "../ref/test-scenes.ts";

import { binary, DEFAULT_BACKEND } from "./js.ts";
import { encodePng } from "./png.ts";

import type { Picture } from "../ref/compare.ts";
import type { Blend } from "../ref/render.ts";
import type { BoxInstance, GlyphInstance, RefScene } from "../ref/scene.ts";

const DIRECTORY = join("artifacts", "e2e", "reference");
const BUNDLE = join(DIRECTORY, "atlas.js");
const TIMEOUT_MS = 60_000;

/** Holds the first line's six letters with either set of the second line's, but not all three sets. */
const SMALL_ATLAS = 112;

/** The glyphs of the line that stays, which the fixture draws first. */
const STAYS = 6;

type Frame = { readonly gpu: Picture; readonly scene: RefScene; readonly blend: Blend };

/** The two frames of one run, with the files of each in `directory`. */
async function run(name: string, args: readonly string[]): Promise<readonly [Frame, Frame]> {
  const directory = join(DIRECTORY, name);
  const paths = (frame: string) => ({ scene: join(directory, `${frame}.scene.bin`), raw: join(directory, `${frame}.rgba`) });
  const snap = (frame: string) => JSON.stringify({ step: "snap", ...paths(frame) });

  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const input = `${[snap("before"), JSON.stringify({ step: "call", fn: "scxApp.change" }), snap("after")].join("\n")}\n`;
  const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", "--bundle", BUNDLE, "--size", "320x140", ...args], { stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1", SCX_CACHE_DIR: join(directory, "cache"), SCX_SHADER_CACHE: "" }, timeout: TIMEOUT_MS });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  expect(code, `${out}${err}`).toBe(0);
  const { blend } = blendFor(readAdapter(err, join(directory, "cache")).key);

  const frame = (label: string): Frame => {
    const scene = readScene(new Uint8Array(readFileSync(paths(label).scene)));

    return { scene, blend, gpu: { width: scene.width, height: scene.height, rgba: new Uint8Array(readFileSync(paths(label).raw)) } };
  };

  return [frame("before"), frame("after")];
}

/** The reference's picture of a frame against the GPU's, kept as two PNGs and a line of the report. */
function judge(name: string, { gpu, scene, blend }: Frame) {
  const reference = render(scene, blend);
  const expected = { width: scene.width, height: scene.height, rgba: reference.rgba };
  const result = comparePictures(expected, gpu, CEILING);
  const safe = compareSafe(reference.safe, expected, gpu);
  const glyphPixels = reference.owner.filter((draw) => scene.order[draw]?.glyph === true).length;
  const report = { frame: name, blend, findings: reference.findings, maxDelta: result.maxDelta, histogram: result.histogram, over: result.over, safe: safe.safe, safeDiffering: safe.differ, glyphPixels, atlasVersion: scene.atlas.version };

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

/** A plain box and an opaque gradient box over its corner, with what a GPU that agrees would draw. */
function overlapping(more: Partial<BoxInstance> = {}) {
  const plain = box([0, 0, 4, 4], WHITE);
  const over = box([2, 2, 4, 4], RED, { flags: GRADIENT, gradient: [1, 0, 0, 1], fill_to: BLUE, ...more });
  const scene = sceneOf({ width: 10, height: 10 }, [plain, over]);

  return { scene, gpu: { width: 10, height: 10, rgba: render(scene).rgba } };
}

/** The picture with `levels` added to the red of each pixel named, or taken from it where it would pass 255. */
function off(picture: Picture, pixels: readonly number[], levels: number): Picture {
  const rgba = picture.rgba.slice();

  for (const pixel of pixels) {
    const at = pixel * 4;
    const red = rgba[at] ?? 0;

    rgba[at] = red + levels > 255 ? red - levels : red + levels;
  }

  return { ...picture, rgba };
}

describe("a picture against the reference's", () => {
  test("[split-right] every pixel is counted once by class and once by the kind that changed it last", () => {
    const { scene, gpu } = overlapping();
    const { tally, failed } = judgePicture(scene, gpu, "exact");
    const pixels = (groups: ReadonlyMap<string, { readonly pixels: number }>) => Object.fromEntries([...groups].flatMap(([name, group]) => (group.pixels > 0 ? [[name, group.pixels]] : [])));

    expect(failed).toBe(false);
    expect(pixels(tally.classes)).toEqual({ single: 24, composite: 4, clear: 72 });
    expect(pixels(tally.kinds)).toEqual({ plain: 12, gradient: 16, "clear color": 72 });
    expect(tally.all.pixels).toBe(100);
    expect(kindOf(overlapping({ flags: GRADIENT | CLIP, clip: [0, 0, 10, 10] }).scene, 1)).toBe("gradient clipped");
  });

  test("[fail-kept] [safe-gates] a level on a safe pixel, three on any, or a finding fails and keeps what replays it", () => {
    const { scene, gpu } = overlapping();
    const honest = judgePicture(scene, gpu, "exact");
    const unsafe = judgePicture(scene, off(gpu, [0], 1), "exact");
    const over = judgePicture(scene, off(gpu, [99], CEILING + 1), "exact");
    const refused = judgePicture(sceneOf({ width: 10, height: 10 }, [box([Number.NaN, 0, 4, 4], WHITE)]), { width: 10, height: 10, rgba: render(sceneOf({ width: 10, height: 10 }, [])).rgba }, "exact");
    const folder = join(DIRECTORY, "kept");

    expect(honest).toMatchObject({ failed: false, over: 0 });
    expect(unsafe).toMatchObject({ failed: true, over: 0, firstUnsafe: { x: 0, y: 0, delta: 1 } });
    expect(unsafe.tally.differ).toBe(1);
    expect(over).toMatchObject({ failed: true, over: 1, firstOver: { x: 9, y: 9, delta: CEILING + 1 } });
    expect(refused.failed).toBe(true);
    expect(refused.findings).toHaveLength(1);

    rmSync(folder, { recursive: true, force: true });
    keep(folder, { scene: new Uint8Array([1]), picture: gpu }, unsafe, "{}\n");
    expect(["scene.bin", "gpu.rgba", "gpu.png", "ref.png", "finding.json"].filter((file) => !existsSync(join(folder, file)))).toEqual([]);
  });
});

describe("a picture against the caps of an adapter", () => {
  test("[class-cap] a pixel off by the cap of its class is not over it, and off by one more is", () => {
    const caps = { single: 1, composite: 2, clear: 0 };
    const { scene, gpu } = overlapping();

    for (const [pixelClass, at] of [["single", 0], ["composite", 22], ["clear", 99]] as const) {
      expect(judgePicture(scene, off(gpu, [at], caps[pixelClass]), "exact", caps).over, pixelClass).toBe(0);
      expect(judgePicture(scene, off(gpu, [at], caps[pixelClass] + 1), "exact", caps), pixelClass).toMatchObject({ failed: true, over: 1, firstOver: { pixelClass } });
    }

    // On a pixel that need not be exact, the cap alone decides.
    const translucent = sceneOf({ width: 2, height: 2, clear: [208 / 255, 48 / 255, 48 / 255] }, [box([0, 0, 2, 2], [208, 48, 48, 255], { opacity: 209.464 / 255 })]);
    const drawn = { width: 2, height: 2, rgba: render(translucent, "rounded").rgba };

    expect(judgePicture(translucent, off(drawn, [0], 1), "rounded", caps)).toMatchObject({ failed: false, over: 0, tally: { safe: 0 } });
    expect(judgePicture(translucent, off(drawn, [0], 2), "rounded", caps)).toMatchObject({ failed: true, over: 1 });

    // An adapter with no record is held to the ceiling in every class.
    expect(classCapsFor({ backend: "d3d11", kind: "discrete", vendor: 0x1234 })).toEqual({ caps: { single: CEILING, composite: CEILING, clear: CEILING }, recorded: false });
  });
});

describe("a picture against the way it was blended", () => {
  test("[way-everywhere] the way given to the comparison decides which picture passes", () => {
    // (208, 48, 48) at alpha 209.464 levels over itself. Exact: 208, 48, 48, far from any tie, so safe. Rounded: the source is
    // (171, 39, 39) with alpha 209, and 171 + 208 * 46/255 = 208.52, so red is 209.
    const color: readonly [number, number, number, number] = [208, 48, 48, 255];
    const scene = sceneOf({ width: 2, height: 2, clear: [208 / 255, 48 / 255, 48 / 255] }, [box([0, 0, 2, 2], color, { opacity: 209.464 / 255 })]);
    const gpu = { width: 2, height: 2, rgba: render(scene, "rounded").rgba };

    expect(judgePicture(scene, gpu, "rounded")).toMatchObject({ failed: false, tally: { differ: 0, safe: 0 } });
    expect(judgePicture(scene, gpu, "exact")).toMatchObject({ failed: true, tally: { differ: 4, safe: 4 } });
  });
});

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
    const stale = render({ ...after.scene, atlas: before.scene.atlas }, after.blend);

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
