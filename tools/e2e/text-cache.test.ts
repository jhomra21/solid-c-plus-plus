/**
 * End-to-end test of the shaped-line cache and the per-node culling (D-46), on scx-cards-solid with small fixture scenes
 * (tools/e2e/fixtures/text-cache) and on the stress scene (tools/e2e/stress-daw.test.ts has the rest).
 *
 * Ways this can fail, written before the code, and the check that catches each. The numbers are the failure list in
 * engine/text/include/scx/text/font_engine.h and examples/stress-daw/README.md (items 15 to 24):
 *
 *  1. Stale text after a text, font size or font weight change (1) -> a Solid update changes all three; the picture after it is
 *     byte-identical to a fresh process that starts with the new values, differs from the picture before, and the update shaped
 *     the new lines (cache misses grew) instead of reusing the old ones.
 *  2. Culling a node whose translated subtree is visible, a node whose children overflow it, a node translated into view by its
 *     own translate, a negative translate (4, 5) -> cull-on and cull-off pictures are byte-identical at 1x and 2x, and a probe
 *     pixel of each case has its color, so the scene is shown to draw them.
 *  3. Text ink past its box, at each edge, and a line wider than its column (7) -> same pictures, and text pixels are in each
 *     region.
 *  4. Culling that culls nothing, or everything, and so proves nothing -> the cull-on run culls at least the two parents that are
 *     off the window; the cull-off run culls none.
 *  6. Stale subtree bounds (cached reach of a subtree, engine/tree paint): an off-window subtree is skipped whole, and after a layout
 *     change, a longer text, and a bigger font size (each moves ink or boxes into view without a node of its own on the window
 *     before) the picture still equals a fresh process that starts with the new values, and culling on and off draw the same.
 *  7. A size that rounds to 0 in 26.6 units (10) is raised to 1 px by FreeType -> texts squashed to almost nothing on
 *     one axis emit no glyph and leave the page as it is.
 *  5. A glyph-atlas reset leaves stale quads (3) -> an 86 pixel atlas holds the first picture but not the first and the second
 *     together; the update empties it mid-frame; the picture still equals the fresh one, and the run reports the reset.
 *  7. A layout is evicted in the frame that uses it, so its pointer reads freed memory (row 16 of tools/e2e/text-layout.test.ts)
 *     -> [cache-keeps-used]: a layout is read again through its pointer after 400 more passed the budget in the same frame.
 *  8. The size 0 stands for "no size yet" in a face, so a text of size 0 is measured with the scale that the last layout, or nothing,
 *     left in HarfBuzz -> [zero-size-has-no-width]: it has no width in a new engine and after a layout at 16 pixels.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { comparePixels, ensureDirectory, loadPng, runExecutable } from "./examples.ts";
import { pixelAt } from "./png.ts";
import { layoutOf, rawLab, statsOf } from "./text-lab.ts";

import type { Image } from "./png.ts";

const TIMEOUT_MS = 90_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "text-cache");
const FIXTURES = join("tools", "e2e", "fixtures", "text-cache");
const EXECUTABLE = "scx-cards-solid";
const SIZE = "320x200";
const BACKGROUND = [0x16, 0x18, 0x1d, 255] as const;
const SMALL_ATLAS = 86;
const BOLD_FONT = join("assets", "fonts", "Inter-SemiBold.ttf");

type Paint = {
  readonly visited: number;
  readonly culled: number;
  readonly emitted: number;
  readonly skipped: number;
  readonly skippedNodes: number;
  readonly glyphs: number;
  readonly textHits: number;
  readonly textMisses: number;
  readonly atlasResets: number;
};

type Shot = { readonly stdout: string; readonly paints: readonly Paint[] };

function bundleOf(name: string): string {
  return join(ARTIFACT_DIR, `${name}.js`);
}

async function hello(name: string, args: readonly string[], environment: Readonly<Record<string, string>> = {}): Promise<Shot> {
  const result = await runExecutable(EXECUTABLE, ["--bundle", bundleOf(name), "--size", SIZE, "--bold-font", BOLD_FONT, ...args], environment);

  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("GPU error");
  expect(result.stderr).not.toContain("atlas is full");
  // SAFETY: scx-cards-solid prints one {"type":"paint",...} line per captured frame (examples/cards-solid/solid_app.cc, print_paint).
  const paints = result.stdout.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"paint"')).map((line) => JSON.parse(line) as Paint);

  return { stdout: result.stdout, paints };
}

function last(paints: readonly Paint[]): Paint {
  const paint = paints.at(-1);

  if (paint === undefined) throw new Error("no paint line");

  return paint;
}

type Box = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

/** The pixels inside a box (logical points) that are not the page background. */
function inkIn(image: Image, box: Box, scale: number): number {
  let count = 0;

  for (let y = Math.floor(box.top * scale); y < Math.ceil(box.bottom * scale); y += 1) {
    for (let x = Math.floor(box.left * scale); x < Math.ceil(box.right * scale); x += 1) {
      if (pixelAt(image, x, y).some((value, index) => value !== BACKGROUND[index])) count += 1;
    }
  }

  return count;
}

/** The pixels inside a box (logical points) that differ between two pictures of one size. */
function differingIn(a: Image, b: Image, box: Box, scale: number): number {
  let count = 0;

  for (let y = Math.floor(box.top * scale); y < Math.ceil(box.bottom * scale); y += 1) {
    for (let x = Math.floor(box.left * scale); x < Math.ceil(box.right * scale); x += 1) {
      if (pixelAt(a, x, y).some((value, index) => value !== pixelAt(b, x, y)[index])) count += 1;
    }
  }

  return count;
}

describe("text cache and culling", () => {
  ensureDirectory(ARTIFACT_DIR);

  test("the fixtures build", async () => {
    for (const name of ["change", "fresh", "cull", "bounds", "bounds-fresh", "no-size"]) expect(await bundleApp(join(FIXTURES, `${name}.tsx`), bundleOf(name))).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  describe.each([1, 1.5, 2].map((scale) => [String(scale), scale] as const))("at %sx", (_label, scale) => {
    const stem = (name: string): string => join(ARTIFACT_DIR, `${name}-${scale}x`);

    test("a changed text, size and weight are drawn, not the cached old lines", async () => {
      const fresh = await hello("fresh", ["--scale", String(scale), "--snap", `${stem("fresh")}.png`]);
      const changed = await hello("change", ["--scale", String(scale), "--snap", `${stem("before")}.png`, "--after-snap", `${stem("after")}.png`]);
      const before = loadPng(`${stem("before")}.png`);
      const after = loadPng(`${stem("after")}.png`);

      expect(comparePixels(after, loadPng(`${stem("fresh")}.png`)).bytes).toBe(0);
      expect(comparePixels(before, after).bytes).toBeGreaterThan(0);

      // Each label changed: its region differs between the two pictures.
      for (const region of [{ left: 0, top: 0, right: 320, bottom: 50 }, { left: 0, top: 50, right: 320, bottom: 120 }, { left: 0, top: 120, right: 320, bottom: 200 }]) {
        expect(differingIn(before, after, region, scale)).toBeGreaterThan(20);
      }

      expect(last(changed.paints).textMisses).toBeGreaterThan(changed.paints[0]?.textMisses ?? Infinity);
      expect(fresh.paints.length).toBe(1);
    }, TIMEOUT_MS);

    test("a node whose translated subtree, overflow or ink is on the window is drawn, with culling on and off", async () => {
      const on = await hello("cull", ["--scale", String(scale), "--cull", "on", "--snap", `${stem("cull-on")}.png`]);
      const off = await hello("cull", ["--scale", String(scale), "--cull", "off", "--snap", `${stem("cull-off")}.png`]);
      const image = loadPng(`${stem("cull-on")}.png`);

      expect(comparePixels(image, loadPng(`${stem("cull-off")}.png`)).bytes).toBe(0);
      expect(last(on.paints).culled).toBeGreaterThanOrEqual(2);
      expect(last(off.paints).culled).toBe(0);
      expect(last(on.paints).glyphs).toBe(last(off.paints).glyphs);

      const probes: readonly (readonly [string, number, number, readonly [number, number, number, number]])[] = [
        ["a: child translated into view", 135, 15, [0xef, 0x44, 0x44, 255]],
        ["b: parent translated into view", 100, 40, [0xf9, 0x73, 0x16, 255]],
        ["c: child overflowing a tiny parent", 40, 70, [0x22, 0xc5, 0x5e, 255]],
        ["d: negative translateY", 270, 85, [0x8b, 0x5c, 0xf6, 255]],
      ];

      for (const [label, x, y, color] of probes) expect(pixelAt(image, Math.floor(x * scale), Math.floor(y * scale)), label).toEqual(color);

      const regions: readonly (readonly [string, Box])[] = [
        ["e: left edge", { left: 0, top: 90, right: 20, bottom: 130 }],
        ["e: right edge", { left: 300, top: 90, right: 320, bottom: 130 }],
        ["e: top edge", { left: 180, top: 0, right: 230, bottom: 20 }],
        ["e: bottom edge", { left: 180, top: 185, right: 230, bottom: 200 }],
        ["f: line wider than its column", { left: 0, top: 150, right: 150, bottom: 175 }],
      ];

      for (const [label, box] of regions) expect(inkIn(image, box, scale), label).toBeGreaterThan(20);
    }, TIMEOUT_MS);

    test("a text whose size rounds to nothing draws no glyph", async () => {
      const shot = await hello("no-size", ["--scale", String(scale), "--snap", `${stem("no-size")}.png`]);

      // The two glyphs are the "Wg" that has a size, below the region.
      expect(last(shot.paints).glyphs).toBe(2);
      expect(inkIn(loadPng(`${stem("no-size")}.png`), { left: 0, top: 0, right: 320, bottom: 140 }, scale)).toBe(0);
    }, TIMEOUT_MS);

    test("a subtree off the window is skipped whole, and drawn when a change brings it into view (bounds are not stale)", async () => {
      const args = ["--scale", String(scale)];
      const on = await hello("bounds", [...args, "--cull", "on", "--snap", `${stem("bounds-on-before")}.png`, "--after-snap", `${stem("bounds-on-after")}.png`]);
      const off = await hello("bounds", [...args, "--cull", "off", "--snap", `${stem("bounds-off-before")}.png`, "--after-snap", `${stem("bounds-off-after")}.png`]);
      const fresh = await hello("bounds-fresh", [...args, "--cull", "on", "--snap", `${stem("bounds-fresh")}.png`]);
      const before = loadPng(`${stem("bounds-on-before")}.png`);
      const after = loadPng(`${stem("bounds-on-after")}.png`);

      // Culling on and off draw the same pixels before and after the change, and the changed picture is the fresh one.
      expect(comparePixels(before, loadPng(`${stem("bounds-off-before")}.png`)).bytes).toBe(0);
      expect(comparePixels(after, loadPng(`${stem("bounds-off-after")}.png`)).bytes).toBe(0);
      expect(comparePixels(after, loadPng(`${stem("bounds-fresh")}.png`)).bytes).toBe(0);
      expect(comparePixels(before, after).bytes).toBeGreaterThan(0);
      expect(fresh.paints.length).toBe(1);

      // Subtrees were skipped whole, and with culling off none were, so the nodes walked plus the nodes skipped are all of them.
      expect(on.paints.every((paint) => paint.skipped >= 1)).toBe(true);
      expect(off.paints.every((paint) => paint.skipped === 0)).toBe(true);
      expect(last(on.paints).visited + last(on.paints).skippedNodes).toBe(last(off.paints).visited);
      expect(last(on.paints).culled).toBeGreaterThanOrEqual(1);

      const at = (image: Image, x: number, y: number) => pixelAt(image, Math.floor(x * scale), Math.floor(y * scale));

      // Overflow and a static translate inside an off-window subtree are drawn both times.
      for (const image of [before, after]) {
        expect(at(image, 60, 15), "g: grandchild overflowing a parent that is off the window").toEqual([0xef, 0x44, 0x44, 255]);
        expect(at(image, 70, 40), "h: child translated into view by its own translateX").toEqual([0x22, 0xc5, 0x5e, 255]);
      }

      // Layout, text and font size moved each of these subtrees into view: nothing before, ink after.
      expect(at(before, 30, 70), "i: before the layout change").toEqual(BACKGROUND);
      expect(at(after, 30, 70), "i: after the layout change").toEqual([0xea, 0xb3, 0x08, 255]);

      const grown: readonly (readonly [string, Box])[] = [
        ["j: text that grew", { left: 0, top: 90, right: 60, bottom: 120 }],
        ["k: font size that grew", { left: 0, top: 130, right: 30, bottom: 190 }],
      ];

      for (const [label, box] of grown) {
        expect(inkIn(before, box, scale), `${label}, before`).toBe(0);
        expect(inkIn(after, box, scale), `${label}, after`).toBeGreaterThan(20);
      }
    }, TIMEOUT_MS);  });

  test("a glyph atlas that fills is emptied and the frame is made again", async () => {
    const stem = join(ARTIFACT_DIR, "small-atlas");
    const fresh = await hello("fresh", ["--snap", `${stem}-fresh.png`]);
    const small = await hello("change", ["--atlas-side", String(SMALL_ATLAS), "--snap", `${stem}-before.png`, "--after-snap", `${stem}-after.png`]);

    expect(fresh.paints.length).toBe(1);
    expect(small.paints[0]?.atlasResets).toBe(0);
    expect(last(small.paints).atlasResets).toBeGreaterThanOrEqual(1);
    expect(comparePixels(loadPng(`${stem}-after.png`), loadPng(`${stem}-fresh.png`)).bytes).toBe(0);
  }, TIMEOUT_MS);
});

describe("layouts in use (Phase 3 M1)", () => {
  test("[cache-keeps-used] a layout handed out stays as it was for the whole frame, however far the budget is passed", async () => {
    const budget = 50_000;
    const frame = { op: "frame", value: 1 };
    const kept = ["one line", "three short\nparagraphs of\ntext", "a text that wraps over a few lines"].map((text, index) => layoutOf(text, { width: 90, name: `kept${index}` }));
    const others = Array.from({ length: 400 }, (_, index) => layoutOf(`${index} other`, { width: 90 }));
    const again = kept.map(({ name }) => ({ op: "again", name: name ?? "" }));
    const results = await rawLab([{ op: "budget", value: budget }, frame, ...others, frame, ...kept, ...others, { op: "stats" }, ...again, frame, { op: "stats" }]);
    const bodies = (from: number): string[] => results.slice(from, from + kept.length).map((line) => line.replace(/,"allocations":\[[\d,]*\]/u, ""));
    const passed = results.length - again.length - 3;

    expect(statsOf(results[passed]).bytes).toBeGreaterThan(budget);
    expect(statsOf(results[passed]).evictions).toBeGreaterThan(0);
    expect(bodies(passed + 1)).toEqual(bodies(3 + others.length));
    // The next frame gives back what this one was let to keep.
    expect(statsOf(results.at(-1)).bytes).toBeLessThanOrEqual(budget);
  }, TIMEOUT_MS);

  test("[zero-size-has-no-width] a line of size 0 has no width, whatever the face was used for before", async () => {
    const none = (text: string) => ({ op: "shape", text, size_units: 0, weight: 400 });
    const results = await rawLab([none("before"), layoutOf("between"), none("after")]);

    for (const at of [0, 2]) expect(results[at]).toContain('{"width":0,');
  }, TIMEOUT_MS);
});

/** The GPU runs the glyph E2E covers: Direct3D 11 and 12, each on the hardware adapter and on WARP (Metal on macOS). */
const GLYPH_RUNS: readonly (readonly [string, Readonly<Record<string, string>>])[] =
  process.platform === "darwin"
    ? [["Metal", {}]]
    : [
        ["D3D11 hardware", { SCX_GPU_BACKEND: "d3d11" }],
        ["D3D12 hardware", { SCX_GPU_BACKEND: "d3d12" }],
        ["D3D11 WARP", { SCX_GPU_BACKEND: "d3d11", SCX_GPU_ADAPTER: "warp" }],
        ["D3D12 WARP", { SCX_GPU_BACKEND: "d3d12", SCX_GPU_ADAPTER: "warp" }],
      ];

describe("glyph pixels do not depend on atlas placement (D-50)", () => {
  ensureDirectory(ARTIFACT_DIR);

  test("the history fixture builds", async () => {
    expect(await bundleApp(join(FIXTURES, "history.tsx"), bundleOf("history"))).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  describe.each(GLYPH_RUNS)("on %s", (label, environment) => {
    const slug = label.replaceAll(" ", "-").toLowerCase();

    describe.each([1, 1.5, 2])("at %sx", (scale) => {
      test("text drawn after a decoy has filled the atlas matches the same text drawn into a fresh atlas", async () => {
        const stem = (name: string): string => join(ARTIFACT_DIR, `glyphs-${slug}-${scale}x-${name}`);
        const args = ["--scale", String(scale)];
        const fresh = await hello("fresh", [...args, "--snap", `${stem("fresh")}.png`], environment);
        const history = await hello("history", [...args, "--snap", `${stem("before")}.png`, "--after-snap", `${stem("after")}.png`], environment);
        const after = loadPng(`${stem("after")}.png`);

        expect(fresh.paints.length).toBe(1);
        expect(history.paints.length).toBeGreaterThan(0);
        // The decoy was drawn before the change, so the labels changed; the change is not a no-op.
        expect(comparePixels(loadPng(`${stem("before")}.png`), after).bytes).toBeGreaterThan(0);
        expect(comparePixels(after, loadPng(`${stem("fresh")}.png`)).bytes).toBe(0);

        for (const region of [{ left: 0, top: 0, right: 320, bottom: 50 }, { left: 0, top: 50, right: 320, bottom: 120 }, { left: 0, top: 120, right: 320, bottom: 200 }]) {
          expect(inkIn(after, region, scale)).toBeGreaterThan(20);
        }
      }, TIMEOUT_MS);
    });
  });
});
