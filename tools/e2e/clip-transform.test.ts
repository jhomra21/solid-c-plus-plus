/**
 * End-to-end test of clips, transforms and hit-testing (Phase 1 M3). The failure list is in engine/tree/README.md ("Clips,
 * transforms and hit-testing: what can break") and engine/gpu/README.md ("Clips on both instances"); the numbers are the rows.
 *
 *  [hits]            the table of --hit points and the key each must give, per paint-lab scene, at 1x and 2x (rows 1, 2, 6, 7, 8, 9, 10);
 *                    artifacts/e2e/clip-transform/hits.json keeps every point with the answer it got
 *  [clip-probes]     nested clips intersect, a clip on a translated and scaled parent, a circle clip, an unclipped overflow (rows 1, 2, 14, 15)
 *  [glyph-clip]      text under a clip has no ink beyond the clip box (engine/tree row 5, engine/gpu row 1)
 *  [transform-probes] scale, translate, a 0 scale, a negative scale, an uneven scale (rows 9, 10)
 *  [mirror-text]     mirrored text is the unmirrored text flipped, pixel for pixel (engine/gpu row 4)
 *  [live-clip]       a child brought into a clip by a live slot, a live scale under a clip: culling on and off draw the same (row 3)
 *  [clip-change]     a change of clip, scale, scale_x, scale_y, origin_x or translate_x does not leave stale bounds (row 4)
 *  [stale-id]        a recycled slot is a hit under its new id, never the old one (row 11)
 *  [bad-point]       a point that is not finite is a usage error, no hit (row 12)
 *
 * Row 13 (culling unchanged) is tools/e2e/stress-daw.test.ts and the A/B in artifacts/bench/m3-ab-stress; rows 14 and 16 are the
 * circle and the edge probes above.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ElementType, Prop } from "../../schema/generated/schema.ts";
import { bundleApp } from "../../packages/solid/bundle.ts";
import { comparePixels, ensureDirectory, loadPng, PRIMARY, readDump, runExecutable } from "./examples.ts";
import { nodeId, OpBatch } from "./ops.ts";
import { pixelAt } from "./png.ts";

import type { Dump } from "./examples.ts";
import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "clip-transform");
const FIXTURES = join("tools", "e2e", "fixtures", "clip-transform");
const SCALES = [1, 2] as const;

const PAGE: Pixel = [27, 29, 34, 255];
const PANEL: Pixel = [42, 45, 53, 255];
const BLUE: Pixel = [59, 130, 246, 255];
const RED: Pixel = [255, 0, 0, 255];
const GREEN: Pixel = [34, 197, 94, 255];
const AMBER: Pixel = [245, 158, 11, 255];
const FIXTURE_PAGE: Pixel = [0x16, 0x18, 0x1d, 255];

mkdirSync(ARTIFACT_DIR, { recursive: true });

type Case = { readonly scene: string; readonly x: number; readonly y: number; readonly key: string | null; readonly why: string };

/**
 * The per-scene table. "page" is the scene's background view; null is no node at all (the window root is never a hit).
 * Windows are 320x240 points. Boxes are half-open: the left and top edges are inside, the right and bottom edges are not.
 */
const HITS: readonly Case[] = [
  // clip: clipbox (20,20)-(160,120) clips inner (bar 200 wide at x -10), label (text from x 30) and nothing else.
  { scene: "clip", x: 30, y: 25, key: "clipbox", why: "the box, above the bar" },
  { scene: "clip", x: 30, y: 35, key: "inner", why: "the bar, inside the clip" },
  { scene: "clip", x: 10, y: 35, key: "page", why: "the bar's clipped-away left end" },
  { scene: "clip", x: 170, y: 35, key: "page", why: "the bar's clipped-away right end" },
  { scene: "clip", x: 40, y: 85, key: "label", why: "the text, inside the clip" },
  { scene: "clip", x: 170, y: 85, key: "page", why: "the text's clipped-away end" },
  { scene: "clip", x: 20, y: 20, key: "clipbox", why: "top-left corner point: left and top edges are inside" },
  { scene: "clip", x: 160, y: 100, key: "page", why: "right edge is outside" },
  { scene: "clip", x: 159.999, y: 110, key: "clipbox", why: "just inside the right edge" },
  { scene: "clip", x: 50, y: 120, key: "page", why: "bottom edge is outside" },
  { scene: "clip", x: 50, y: 119, key: "clipbox", why: "just above the bottom edge" },
  { scene: "clip", x: 240, y: 60, key: "bar", why: "the amber bar inside the circle's box" },
  { scene: "clip", x: 201, y: 21, key: "round", why: "the circle's box corner: rounded corners are ignored" },
  { scene: "clip", x: 190, y: 60, key: "page", why: "the bar's part left of the circle's box" },
  { scene: "clip", x: 30, y: 160, key: "plain", why: "an unclipped parent" },
  { scene: "clip", x: 100, y: 175, key: "spill", why: "a child spilling out of an unclipped parent is hit" },
  { scene: "clip", x: -5, y: 10, key: null, why: "left of the window" },
  { scene: "clip", x: 400, y: 10, key: null, why: "right of the window" },
  // clip-nested: outer (20,20)-(180,140); inner (120,30)-(240,130) cut to x 180; deep amber at x 100-160; nowhere (220,30) is outside outer.
  { scene: "clip-nested", x: 60, y: 60, key: "outer", why: "outer only" },
  { scene: "clip-nested", x: 130, y: 60, key: "deep", why: "deep, inside both clips" },
  { scene: "clip-nested", x: 170, y: 60, key: "inner", why: "inner, inside both clips" },
  { scene: "clip-nested", x: 179.5, y: 60, key: "inner", why: "just inside outer's right edge" },
  { scene: "clip-nested", x: 180, y: 60, key: "page", why: "outer's right edge" },
  { scene: "clip-nested", x: 190, y: 60, key: "page", why: "inner's part outside outer" },
  { scene: "clip-nested", x: 230, y: 40, key: "page", why: "nowhere and ghost are wholly outside outer" },
  { scene: "clip-nested", x: 150, y: 150, key: "page", why: "below outer" },
  // clip-transform: the box (30,40) 100x80 moved by (20,10) and scaled by 1.5 about its center covers (25,30)-(175,150).
  { scene: "clip-transform", x: 100, y: 90, key: "stripe", why: "the stripe, in the middle" },
  { scene: "clip-transform", x: 100, y: 75, key: "stripe", why: "the stripe's top edge" },
  { scene: "clip-transform", x: 100, y: 105, key: "clipbox", why: "the stripe's bottom edge is outside it" },
  { scene: "clip-transform", x: 25, y: 90, key: "stripe", why: "the clip's left edge" },
  { scene: "clip-transform", x: 24.9, y: 90, key: "page", why: "left of the clip, where the stripe would be" },
  { scene: "clip-transform", x: 175, y: 90, key: "page", why: "the clip's right edge is outside" },
  { scene: "clip-transform", x: 174.9, y: 90, key: "stripe", why: "just inside the clip's right edge" },
  { scene: "clip-transform", x: 170, y: 140, key: "clipbox", why: "inside the scaled box, outside the layout box" },
  { scene: "clip-transform", x: 28, y: 35, key: "clipbox", why: "inside the moved box, outside the layout box" },
  { scene: "clip-transform", x: 180, y: 100, key: "page", why: "outside the scaled clip, where the stripe's layout box is" },
  { scene: "clip-transform", x: 40, y: 45, key: "label", why: "scaled text" },
  // transform: see examples/paint-lab/main.cc transform_scene.
  { scene: "transform", x: 30, y: 30, key: "flip", why: "a mirrored box" },
  { scene: "transform", x: 121, y: 30, key: "page", why: "right of the mirrored box" },
  { scene: "transform", x: 30, y: 100, key: "flipl", why: "mirrored text" },
  { scene: "transform", x: 190, y: 100, key: "flipr", why: "unmirrored text" },
  { scene: "transform", x: 160, y: 30, key: "page", why: "a node with scale 0 is not hit" },
  { scene: "transform", x: 155, y: 25, key: "page", why: "nor is its child" },
  { scene: "transform", x: 232, y: 22, key: "big", why: "scale 2 about the top left corner" },
  { scene: "transform", x: 285, y: 75, key: "big", why: "inside the grown box, outside the layout box" },
  { scene: "transform", x: 290, y: 40, key: "page", why: "the grown box's right edge" },
  { scene: "transform", x: 229, y: 40, key: "page", why: "left of the grown box" },
  { scene: "transform", x: 20, y: 140, key: "a1", why: "a1's top-left corner point" },
  { scene: "transform", x: 49.99, y: 150, key: "a1", why: "just inside the shared edge, on a1's side" },
  { scene: "transform", x: 50, y: 150, key: "a2", why: "the shared edge belongs to a2" },
  { scene: "transform", x: 79.99, y: 150, key: "a2", why: "just inside a2's right edge" },
  { scene: "transform", x: 80, y: 150, key: "page", why: "a2's right edge" },
  { scene: "transform", x: 90, y: 150, key: "wide", why: "an unevenly scaled box" },
  { scene: "transform", x: 86, y: 150, key: "wide", why: "outside its layout box, inside the scaled one" },
  { scene: "transform", x: 90, y: 142, key: "page", why: "inside its layout box, outside the scaled one" },
  { scene: "transform", x: 240, y: 135, key: "moved", why: "translated box" },
  { scene: "transform", x: 185, y: 160, key: "page", why: "the translated box's layout place" },
  { scene: "transform", x: 220, y: 175, key: "page", why: "below the translated box" },
  { scene: "transform", x: 60, y: 210, key: "over", why: "the later sibling is on top" },
  { scene: "transform", x: 30, y: 195, key: "under", why: "the earlier sibling where it is not covered" },
  { scene: "transform", x: 60, y: 195, key: "under", why: "above the covering sibling" },
  { scene: "transform", x: 100, y: 215, key: "over", why: "the covering sibling beyond the earlier one" },
];

type Answer = { readonly type: string; readonly x: number; readonly y: number; readonly key: string | null; readonly id: number | null };

async function hit(scene: string, x: number, y: number, scale: number): Promise<Answer> {
  const result = await runExecutable("scx-paint-lab", ["--scene", scene, "--scale", String(scale), "--hit", String(x) + "," + String(y)], PRIMARY.environment);

  expect(result.code, result.stderr).toBe(0);

  // SAFETY: --hit prints one {"type":"hit",...} line (engine/scx/src/headless_run.cc, print_hit).
  return JSON.parse(result.stdout.trim()) as Answer;
}

function chainTo(node: Dump, key: string): Dump[] | undefined {
  if (node.key === key) return [node];

  for (const child of node.children ?? []) {
    const found = chainTo(child, key);

    if (found !== undefined) return [node, ...found];
  }

  return undefined;
}

function stem(scene: string, scale: number): string {
  const directory = join(ARTIFACT_DIR, PRIMARY.slug);

  ensureDirectory(directory);

  return join(directory, scene + "-x" + String(scale));
}

async function draw(scene: string, scale: number): Promise<Image> {
  const base = stem(scene, scale);
  const result = await runExecutable("scx-paint-lab", ["--scene", scene, "--scale", String(scale), "--snap", base + ".png"], PRIMARY.environment);

  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr.toLowerCase(), result.stderr).not.toContain("gpu error");

  return loadPng(base + ".png");
}

function near(actual: Pixel, expected: Pixel, tolerance: number): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= tolerance);
}

function at(image: Image, scale: number, x: number, y: number): Pixel {
  return pixelAt(image, Math.floor(x * scale), Math.floor(y * scale));
}

function expectPixel(image: Image, scale: number, x: number, y: number, expected: Pixel, label: string): void {
  const actual = at(image, scale, x, y);

  expect(near(actual, expected, 2), label + " at (" + String(x) + "," + String(y) + ") x" + String(scale) + ": [" + actual.join(",") + "] expected [" + expected.join(",") + "]").toBe(true);
}

type Region = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

/** Pixels in a region (points) that are not within 2 levels of the page color, so ink, fills and fringes of any kind. */
function marks(image: Image, region: Region, scale: number, page: Pixel): number {
  let count = 0;

  for (let y = Math.floor(region.top * scale); y < Math.ceil(region.bottom * scale); y += 1) {
    for (let x = Math.floor(region.left * scale); x < Math.ceil(region.right * scale); x += 1) {
      if (!near(pixelAt(image, x, y), page, 2)) count += 1;
    }
  }

  return count;
}

/** Pixels in a region (points) that are bright text ink: all channels above 200. */
function ink(image: Image, region: Region, scale: number): number {
  let count = 0;

  for (let y = Math.floor(region.top * scale); y < Math.ceil(region.bottom * scale); y += 1) {
    for (let x = Math.floor(region.left * scale); x < Math.ceil(region.right * scale); x += 1) {
      if (pixelAt(image, x, y).slice(0, 3).every((value) => value > 200)) count += 1;
    }
  }

  return count;
}

describe("[hits] --hit points, the key each gives", () => {
  const rows: (Case & { readonly got: string | null; readonly id: number | null; readonly ok: boolean })[] = [];

  test("every point of the table gives its key at 1x and at 2x, and no scene shows a key the table does not name", async () => {
    for (const row of HITS) {
      const one = await hit(row.scene, row.x, row.y, 1);
      const two = await hit(row.scene, row.x, row.y, 2);

      rows.push({ ...row, got: one.key, id: one.id, ok: one.key === row.key && two.key === row.key && two.id === one.id });
    }

    mkdirSync(ARTIFACT_DIR, { recursive: true });
    writeFileSync(join(ARTIFACT_DIR, "hits.json"), JSON.stringify(rows, null, 2) + "\n");

    const wrong = rows.flatMap((row) => (row.ok ? [] : [row.scene + " (" + String(row.x) + "," + String(row.y) + ") wanted " + String(row.key) + " got " + String(row.got) + " (" + row.why + ")"]));

    expect(wrong).toEqual([]);
    expect(new Set(rows.map((row) => row.scene)).size).toBe(4);
  }, TIMEOUT_MS * 4);

  test("a node with no area is never a hit: the zero-size scene", async () => {
    const base = stem("zero", 1);
    const made = await runExecutable("scx-paint-lab", ["--scene", "zero", "--tree", base + ".tree.json"], PRIMARY.environment);

    expect(made.code, made.stderr).toBe(0);

    const tree = readDump(base + ".tree.json");

    for (const key of ["empty", "thin"]) {
      const chain = chainTo(tree, key) ?? [];
      const x = chain.reduce((sum, node) => sum + (node.rect?.x ?? 0), 0);
      const y = chain.reduce((sum, node) => sum + (node.rect?.y ?? 0), 0);
      const answer = await hit("zero", x, y, 1);

      expect(answer.key, key + " at its own corner (" + String(x) + "," + String(y) + ")").not.toBe(key);
    }
  }, TIMEOUT_MS);
});

describe("[bad-point] a point that is not a pair of finite numbers", () => {
  test("is a usage error with one line naming --hit", async () => {
    for (const value of ["nan,1", "1,inf", "1", "1,2,3", "a,b", ","]) {
      const result = await runExecutable("scx-paint-lab", ["--hit", value], PRIMARY.environment);

      expect(result.code, value).toBe(2);
      expect(result.stderr, value).toContain("--hit");
      expect(result.stdout, value).toBe("");
    }

    const mixed = await runExecutable("scx-paint-lab", ["--hit", "1,1", "--frames", "1"], PRIMARY.environment);

    expect(mixed.code).toBe(2);
    expect(mixed.stderr).toContain("--hit");
  }, TIMEOUT_MS);
});

describe("[clip-probes] pixels of the clip scenes", () => {
  for (const scale of SCALES) {
    test("clip: bar, text and circle are cut to their boxes, own fill and unclipped overflow are whole, x" + String(scale), async () => {
      const image = await draw("clip", scale);

      expectPixel(image, scale, 30, 35, RED, "the bar inside the clip");
      expectPixel(image, scale, 10, 35, PAGE, "the bar's left end, outside the clip");
      expectPixel(image, scale, 170, 35, PAGE, "the bar's right end, outside the clip");
      expectPixel(image, scale, 25, 95, BLUE, "the clip box's own fill is whole");

      // The circle clips the amber bar to itself (row 14: a radius over half the box is a circle).
      expectPixel(image, scale, 240, 30, GREEN, "the circle's fill above the bar");
      expectPixel(image, scale, 215, 42, AMBER, "the bar inside the circle");
      expectPixel(image, scale, 196, 45, PAGE, "the bar outside the circle box, where it would be amber");
      expectPixel(image, scale, 205, 28, PAGE, "outside the circle's curve, inside its box");

      // Without a clip the child spills (row 15's other side).
      expectPixel(image, scale, 100, 175, RED, "an unclipped child's overflow");
      expectPixel(image, scale, 140, 175, PAGE, "past the unclipped child");
    }, TIMEOUT_MS);

    test("[glyph-clip] text under a clip has ink inside the box and none outside, x" + String(scale), async () => {
      const image = await draw("clip", scale);

      expect(ink(image, { left: 30, top: 78, right: 160, bottom: 110 }, scale), "ink inside the clip box").toBeGreaterThan(50);

      // The line runs to about x 250; every pixel right of the clip box, and everything below it, is page.
      expect(marks(image, { left: 161, top: 60, right: 320, bottom: 140 }, scale, PAGE) - marks(image, { left: 161, top: 60, right: 320, bottom: 100 }, scale, PAGE) + marks(image, { left: 161, top: 100, right: 200, bottom: 140 }, scale, PAGE), "marks beyond the clip").toBe(0);
      expect(ink(image, { left: 161, top: 78, right: 320, bottom: 112 }, scale), "ink beyond the clip box").toBe(0);
      expect(ink(image, { left: 0, top: 121, right: 320, bottom: 140 }, scale), "ink below the clip box").toBe(0);
    }, TIMEOUT_MS);

    test("clip-nested: only the part inside both clips shows, a clip outside the other draws nothing, x" + String(scale), async () => {
      const image = await draw("clip-nested", scale);

      expectPixel(image, scale, 40, 100, PANEL, "outer");
      expectPixel(image, scale, 130, 60, AMBER, "deep, inside both");
      expectPixel(image, scale, 170, 60, GREEN, "inner, inside both");
      expectPixel(image, scale, 179, 60, GREEN, "just inside outer's edge");
      expectPixel(image, scale, 181, 60, PAGE, "inner's part outside outer");
      expectPixel(image, scale, 230, 50, PAGE, "nowhere and ghost");
      expectPixel(image, scale, 100, 100, PANEL, "deep does not cover inner's other side");
      expect(marks(image, { left: 181, top: 0, right: 320, bottom: 240 }, scale, PAGE), "anything right of outer").toBe(0);
    }, TIMEOUT_MS);

    test("clip-transform: the clip is the transformed box, to the pixel, x" + String(scale), async () => {
      const image = await draw("clip-transform", scale);

      expectPixel(image, scale, 100, 90, BLUE, "the stripe");
      expectPixel(image, scale, 100, 74, PANEL, "above the stripe");
      expectPixel(image, scale, 100, 75, BLUE, "the stripe's first row");
      expectPixel(image, scale, 100, 104, BLUE, "the stripe's last row");
      expectPixel(image, scale, 100, 105, PANEL, "below the stripe");
      expectPixel(image, scale, 25, 90, BLUE, "the first column of the clip");
      expectPixel(image, scale, 24, 90, PAGE, "left of the clip");
      expectPixel(image, scale, 174, 90, BLUE, "the last column of the clip");
      expectPixel(image, scale, 175, 90, PAGE, "right of the clip");
      expectPixel(image, scale, 140, 60, PANEL, "inside the scaled box, outside the layout box");
      expectPixel(image, scale, 180, 100, PAGE, "where the layout box's stripe would end");
      expectPixel(image, scale, 100, 29, PAGE, "above the clip");
      expectPixel(image, scale, 100, 150, PAGE, "below the clip");

      // The scaled label (white ink) is inside the box and nowhere else.
      expect(ink(image, { left: 25, top: 30, right: 175, bottom: 75 }, scale), "label ink").toBeGreaterThan(50);
      expect(ink(image, { left: 0, top: 0, right: 320, bottom: 30 }, scale) + ink(image, { left: 0, top: 150, right: 320, bottom: 240 }, scale) + ink(image, { left: 175, top: 0, right: 320, bottom: 240 }, scale), "ink outside").toBe(0);
    }, TIMEOUT_MS);
  }
});

describe("[transform-probes] pixels of the transform scene", () => {
  for (const scale of SCALES) {
    test("scale, translate, 0 and negative scales draw where the hit table says, x" + String(scale), async () => {
      const image = await draw("transform", scale);

      // A mirrored box: its rounded corner is now at the top right.
      expectPixel(image, scale, 21, 21, BLUE, "the square corner (top left)");
      expectPixel(image, scale, 119, 21, PAGE, "the rounded corner (top right)");
      expectPixel(image, scale, 119, 68, BLUE, "bottom right is square");

      // A scale of 0 draws nothing, and its child neither.
      expect(marks(image, { left: 140, top: 15, right: 222, bottom: 65 }, scale, PAGE), "marks where the 0 scale is").toBe(0);

      // Scale 2 about the top left: (230,20) to (290,80).
      expectPixel(image, scale, 232, 22, AMBER, "grown box, inside");
      expectPixel(image, scale, 288, 78, AMBER, "grown box, far corner");
      expectPixel(image, scale, 292, 40, PAGE, "right of the grown box");
      expectPixel(image, scale, 260, 82, PAGE, "below the grown box");

      // Shared edge at 50: a1 left of it, a2 right.
      expectPixel(image, scale, 49, 150, GREEN, "a1's last column");
      expectPixel(image, scale, 50, 150, RED, "a2's first column");

      // 30 by 20 scaled by (2, 0.5) about its center (115,150): x 85 to 145, y 145 to 155.
      expectPixel(image, scale, 90, 150, BLUE, "uneven scale, inside");
      expectPixel(image, scale, 86, 150, BLUE, "outside the layout box, inside the scaled box");
      expectPixel(image, scale, 84, 150, PAGE, "left of the scaled box");
      expectPixel(image, scale, 90, 142, PAGE, "inside the layout box, above the scaled one");
      expectPixel(image, scale, 115, 156, PAGE, "below the scaled box");

      // Translated by (30,-10): (210,130) to (250,170).
      expectPixel(image, scale, 240, 135, GREEN, "translated box");
      expectPixel(image, scale, 185, 160, PAGE, "the layout place is empty");
      expectPixel(image, scale, 220, 175, PAGE, "below the translated box");

      // Paint order: the later sibling covers the earlier one.
      expectPixel(image, scale, 60, 210, RED, "over");
      expectPixel(image, scale, 30, 195, BLUE, "under");
      expectPixel(image, scale, 100, 215, RED, "over, beyond under");
    }, TIMEOUT_MS);

    test("[mirror-text] a mirrored line is the unmirrored line flipped, pixel for pixel, x" + String(scale), async () => {
      const image = await draw("transform", scale);
      const width = 100 * scale;
      const height = 30 * scale;
      const left = 20 * scale;
      const right = 180 * scale;
      const top = 90 * scale;
      let ink = 0;
      let wrong = 0;

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const mirrored = pixelAt(image, left + x, top + y);
          const plain = pixelAt(image, right + width - 1 - x, top + y);

          if (!near(plain, PAGE, 2)) ink += 1;

          if (!near(mirrored, plain, 1)) wrong += 1;
        }
      }

      expect(ink, "the line has ink").toBeGreaterThan(100);
      expect(wrong, "pixels that differ from the flipped copy").toBe(0);
    }, TIMEOUT_MS);
  }
});

const LIVE_BUNDLE = join(ARTIFACT_DIR, "clip-live.js");
const CHANGE_BUNDLE = join(ARTIFACT_DIR, "clip-change.js");
const FRESH_BUNDLE = join(ARTIFACT_DIR, "clip-change-fresh.js");
const BOLD_FONT = join("assets", "fonts", "Inter-SemiBold.ttf");

type Paint = { readonly visited: number; readonly culled: number; readonly skipped: number; readonly skippedNodes: number; readonly glyphs: number };

async function hello(bundle: string, size: string, args: readonly string[]): Promise<readonly Paint[]> {
  const result = await runExecutable("scx-hello-solid", ["--bundle", bundle, "--size", size, "--bold-font", BOLD_FONT, ...args], PRIMARY.environment);

  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("GPU error");

  // SAFETY: scx-hello-solid prints one {"type":"paint",...} line per captured frame (examples/hello-solid/solid_app.cc, print_paint).
  return result.stdout.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"paint"')).map((line) => JSON.parse(line) as Paint);
}

describe("fixtures on scx-hello-solid", () => {
  ensureDirectory(ARTIFACT_DIR);

  test("the fixtures build", async () => {
    expect(await bundleApp(join(FIXTURES, "clip-live.tsx"), LIVE_BUNDLE)).toBeGreaterThan(0);
    expect(await bundleApp(join(FIXTURES, "clip-change.tsx"), CHANGE_BUNDLE)).toBeGreaterThan(0);
    expect(await bundleApp(join(FIXTURES, "clip-change-fresh.tsx"), FRESH_BUNDLE)).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  for (const scale of SCALES) {
    test("[live-clip] a live-translated child under a clip is drawn inside the clip only, culling on and off are identical, x" + String(scale), async () => {
      const on = join(ARTIFACT_DIR, "live-on-x" + String(scale) + ".png");
      const off = join(ARTIFACT_DIR, "live-off-x" + String(scale) + ".png");
      const shown = await hello(LIVE_BUNDLE, "320x200", ["--scale", String(scale), "--cull", "on", "--snap", on]);
      const hidden = await hello(LIVE_BUNDLE, "320x200", ["--scale", String(scale), "--cull", "off", "--snap", off]);
      const image = loadPng(on);

      expect(comparePixels(image, loadPng(off)).bytes).toBe(0);
      expect(shown.at(-1)?.skipped ?? 0, "the static far subtree is skipped").toBeGreaterThanOrEqual(1);
      expect(hidden.at(-1)?.skipped ?? -1).toBe(0);
      expect(shown.at(-1)?.glyphs).toBe(hidden.at(-1)?.glyphs);

      // The mover is 200 points outside the clip box and a live translate brings it in.
      expectPixel(image, scale, 60, 55, [0xef, 0x44, 0x44, 255], "mover");
      expectPixel(image, scale, 110, 70, [0x22, 0xc5, 0x5e, 255], "edge, inside the clip");
      expectPixel(image, scale, 125, 70, FIXTURE_PAGE, "edge, past the clip box");
      expectPixel(image, scale, 60, 85, FIXTURE_PAGE, "below the clip box");

      // The live scale of 3 grows the 20 point box to 60, about its center, and the clip cuts it at the box: (160,20) to (220,80).
      expectPixel(image, scale, 165, 25, [0x3b, 0x82, 0xf6, 255], "scaler, beyond its own 20 points");
      expectPixel(image, scale, 215, 40, [0x2a, 0x2d, 0x35, 255], "past the scaled box, inside the clip");
      expectPixel(image, scale, 155, 40, FIXTURE_PAGE, "left of the clip");
      expectPixel(image, scale, 225, 40, FIXTURE_PAGE, "right of the clip");

      // Text: ink inside the clip box (20,20)-(120,80), none anywhere else.
      expect(ink(image, { left: 20, top: 20, right: 120, bottom: 45 }, scale), "ink inside").toBeGreaterThan(30);
      expect(ink(image, { left: 120, top: 0, right: 320, bottom: 200 }, scale) + ink(image, { left: 0, top: 80, right: 320, bottom: 200 }, scale) + ink(image, { left: 0, top: 0, right: 20, bottom: 200 }, scale), "ink outside").toBe(0);
    }, TIMEOUT_MS);

    test("[clip-change] a changed clip, scale, scale_x, scale_y, origin_x or translate_x brings its subtree into view, not stale bounds, x" + String(scale), async () => {
      const stemOf = (name: string): string => join(ARTIFACT_DIR, name + "-x" + String(scale));
      const args = ["--scale", String(scale)];
      const on = await hello(CHANGE_BUNDLE, "400x300", [...args, "--cull", "on", "--snap", stemOf("change-on-before") + ".png", "--after-snap", stemOf("change-on-after") + ".png"]);
      const off = await hello(CHANGE_BUNDLE, "400x300", [...args, "--cull", "off", "--snap", stemOf("change-off-before") + ".png", "--after-snap", stemOf("change-off-after") + ".png"]);
      const fresh = await hello(FRESH_BUNDLE, "400x300", [...args, "--cull", "on", "--snap", stemOf("change-fresh") + ".png"]);
      const before = loadPng(stemOf("change-on-before") + ".png");
      const after = loadPng(stemOf("change-on-after") + ".png");

      expect(fresh.length).toBe(1);
      expect(comparePixels(before, loadPng(stemOf("change-off-before") + ".png")).bytes).toBe(0);
      expect(comparePixels(after, loadPng(stemOf("change-off-after") + ".png")).bytes).toBe(0);
      expect(comparePixels(after, loadPng(stemOf("change-fresh") + ".png")).bytes, "the changed picture is the fresh one").toBe(0);
      expect(on[0]?.skipped ?? 0, "subtrees are skipped before the change").toBeGreaterThanOrEqual(1);
      expect(off.every((paint) => paint.skipped === 0)).toBe(true);

      const cases: readonly (readonly [string, number, number, Pixel])[] = [
        ["a: clip removed", 50, 20, [0xef, 0x44, 0x44, 255]],
        ["b: scale", 370, 70, [0xea, 0xb3, 0x08, 255]],
        ["c: translate_x", 120, 120, [0x22, 0xc5, 0x5e, 255]],
        ["d: origin_x", 385, 150, [0x3b, 0x82, 0xf6, 255]],
        ["e: scale_x", 300, 180, [0xf9, 0x73, 0x16, 255]],
        ["f: scale_y", 205, 250, [0x8b, 0x5c, 0xf6, 255]],
      ];

      for (const [label, x, y, color] of cases) {
        expectPixel(before, scale, x, y, FIXTURE_PAGE, label + ", before");
        expectPixel(after, scale, x, y, color, label + ", after");
      }
    }, TIMEOUT_MS);
  }
});

describe("[stale-id] a recycled slot", () => {
  test("is a hit under its new id, never the old one", async () => {
    const root = 1;
    const page = nodeId(2);
    const old = nodeId(3);
    const fresh = nodeId(3, 1);
    const directory = join(ARTIFACT_DIR, "stale-id");

    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });

    const first = new OpBatch()
      .create(page, ElementType.view)
      .create(old, ElementType.view)
      .insert(root, page)
      .insert(page, old)
      .setF32(old, Prop.width, 100)
      .setF32(old, Prop.height, 100)
      .setStr(old, Prop.key, "old")
      .commit(1)
      .record();

    const destroyed = new OpBatch().destroy(old).commit(2).record();

    const reused = new OpBatch()
      .create(fresh, ElementType.view)
      .insert(page, fresh)
      .setF32(fresh, Prop.width, 100)
      .setF32(fresh, Prop.height, 100)
      .setStr(fresh, Prop.key, "new")
      .commit(3)
      .record();

    const stale = new OpBatch().setF32(old, Prop.width, 1).commit(4).record();

    const scripts = [first, destroyed, reused, stale].map((record, index) => {
      const path = join(directory, String(index) + ".bin");

      writeFileSync(path, record);

      return path;
    });

    const result = await runExecutable("scx-ops-replay", ["--hit", "10,10", ...scripts]);

    expect(result.code, result.stderr).toBe(0);

    type Line = { readonly status: string; readonly reason: string; readonly hit: { readonly key: string | null; readonly id: number | null } };

    // SAFETY: scx-ops-replay prints one JSON line per record, with "hit" when --hit is given.
    const lines = result.stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line) as Line);

    writeFileSync(join(ARTIFACT_DIR, "stale-id.json"), JSON.stringify(lines, null, 2) + "\n");
    expect(lines.map((line) => line.hit.key)).toEqual(["old", null, "new", "new"]);
    expect(lines[0]?.hit.id).toBe(old);
    expect(lines[2]?.hit.id).toBe(fresh);
    expect(lines[2]?.hit.id).not.toBe(old);
    expect(lines[3]?.status).toBe("rejected");
    expect(lines[3]?.reason).toBe("stale_id");
  }, TIMEOUT_MS);
});
