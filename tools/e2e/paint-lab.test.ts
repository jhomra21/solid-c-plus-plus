/**
 * End-to-end test of the paint primitives (Phase 1 M2): examples/paint-lab on scx::run, one scene per primitive and one with all of
 * them. The failure list is in engine/gpu/README.md ("Paint primitives and the one instance format"); the numbers there are the
 * cases here.
 *
 *  [layout]          the generated header has the offsets the JSON implies, and schema:check refuses an edited JSON (row 1)
 *  [border-wide]     a border wider than half the box paints one solid color (row 2)
 *  [radius-large]    a radius far above half a side is a circle (row 3)
 *  [zero-size]       boxes with no area draw nothing: the picture equals the scene without them (row 4)
 *  [gradient-equal]  equal and reversed stops make a hard step, no NaN holes (row 5)
 *  [gradient-on-stop] pixel centers exactly on a hard stop are the second color on every row, at 1.5x, on both adapters (row 16)
 *  [shadow-hard]     blur 0 is a sharp shifted copy (row 6)
 *  [opacity]         0.5 over a known background, a child of a half-opaque parent, and the decoder (ops-replay.test.ts) (row 7)
 *  [alpha]           premultiplied blend on encoded values; a gradient to a transparent stop does not tint (row 8)
 *  [shadow-falloff]  the shadow fades outward and the box covers it (row 9)
 *  [border-edge]     border color at the edge, fill at the center, one instance (row 10)
 *  [golden]          every scene (the four of M3 included: tools/e2e/clip-transform.test.ts has their probes and hits) at 1x and 2x against the checked-in image (the adapter's cap, D-64), on the hardware adapter and on WARP
 *  [repeat]          ten runs of one scene give one SHA-256 per adapter
 *  [capture-option]  a windowed run without a capture draws, and one with --window-snap captures (row 14)
 *
 * Rows 11 to 13 and 15 are covered by every draw here (a wrong stride or offset is a GPU error or a wrong pixel). Row 12's mapped
 * path exists on Metal only: untested on Windows.
 *
 * Goldens: tools/e2e/fixtures/paint-lab/<scene>-x<scale>.png. SCX_UPDATE_GOLDENS=1 rewrites them from the hardware adapter; review
 * the pictures before committing them.
 */
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureDirectory, loadPng, PRIMARY, readDump, runExecutable, SCENARIOS } from "./examples.ts";
import { PAINT_SCALES as SCALES, PAINT_SCENES as SCENES } from "./golden-cases.ts";
import { goldenName, expectGolden, runForGolden, writeReport } from "./golden.ts";
import { encodePng, pixelAt } from "./png.ts";

import type { Dump } from "./examples.ts";
import type { GoldenDiff } from "./golden.ts";
import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "paint-lab");
const GOLDEN_DIR = join("tools", "e2e", "fixtures", "paint-lab");
const REPEATS = 10;

const PAGE: Pixel = [27, 29, 34, 255];
const LIGHT: Pixel = [230, 230, 230, 255];
const BLUE: Pixel = [59, 130, 246, 255];
const RED: Pixel = [255, 0, 0, 255];
const GREEN: Pixel = [34, 197, 94, 255];
const WHITE: Pixel = [255, 255, 255, 255];
const BLACK: Pixel = [0, 0, 0, 255];

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

mkdirSync(ARTIFACT_DIR, { recursive: true });

mkdirSync(GOLDEN_DIR, { recursive: true });

function stem(scenario: string, scene: string, scale: number): string {
  const directory = join(ARTIFACT_DIR, scenario);

  ensureDirectory(directory);

  return join(directory, scene + "-x" + String(scale));
}

/** Draws one scene to a PNG (and its tree dump) on the given adapter; the error log must be empty. */
async function draw(scenario: (typeof SCENARIOS)[number], scene: string, scale: number): Promise<{ image: Image; tree: Dump }> {
  const base = stem(scenario.slug, scene, scale);
  const result = await runExecutable("scx-paint-lab", ["--scene", scene, "--scale", String(scale), "--snap", base + ".png", "--tree", base + ".tree.json"], scenario.environment);

  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr.toLowerCase(), result.stderr).not.toContain("gpu error");

  return { image: loadPng(base + ".png"), tree: readDump(base + ".tree.json") };
}

/** The nodes from the root down to the keyed one, or undefined. */
function chainTo(node: Dump, key: string): Dump[] | undefined {
  if (node.key === key) return [node];

  for (const child of node.children ?? []) {
    const found = chainTo(child, key);

    if (found !== undefined) return [node, ...found];
  }

  return undefined;
}

/** The window-space rectangle of a keyed node: rects in the dump are relative to the parent. */
function absolute(root: Dump, key: string): Box {
  const chain = chainTo(root, key);
  const own = chain?.at(-1)?.rect;

  if (chain === undefined || own === undefined) throw new Error("no node with key " + key);

  return {
    x: chain.reduce((sum, node) => sum + (node.rect?.x ?? 0), 0),
    y: chain.reduce((sum, node) => sum + (node.rect?.y ?? 0), 0),
    width: own.width,
    height: own.height,
  };
}

function near(actual: Pixel, expected: Pixel, tolerance: number): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= tolerance);
}

function at(image: Image, scale: number, x: number, y: number): Pixel {
  return pixelAt(image, Math.floor(x * scale), Math.floor(y * scale));
}

function show(pixel: Pixel): string {
  return "[" + pixel.join(",") + "]";
}

function expectPixel(image: Image, scale: number, x: number, y: number, expected: Pixel, tolerance: number, label: string): void {
  const actual = at(image, scale, x, y);

  expect(near(actual, expected, tolerance), label + " at (" + String(x) + "," + String(y) + ") x" + String(scale) + ": " + show(actual) + " expected " + show(expected)).toBe(true);
}

function sha256(path: string): string {
  return new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
}

describe("[layout] one source for the C++ and the WGSL instance", () => {
  const SIZES = { rect: 16, f32x4: 16, rgba8: 4, f32: 4, u32: 4 } as const;

  type Field = { readonly name: string; readonly type: string };

  type Instance = { readonly struct: string; readonly fields: readonly Field[] };

  // SAFETY: schema/instance.json has this shape (tools/schema/instance.ts validates it).
  const source = JSON.parse(readFileSync(join("schema", "instance.json"), "utf8")) as { readonly instances: readonly Instance[] };

  test("the generated header has the offsets and strides the JSON implies", () => {
    const header = readFileSync(join("engine", "gpu", "include", "scx", "gpu", "instance.h"), "utf8");

    for (const instance of source.instances) {
      let offset = 0;

      for (const field of instance.fields) {
        expect(header, instance.struct + "." + field.name).toContain("static_assert(offsetof(" + instance.struct + ", " + field.name + ") == " + String(offset) + ");");
        // SAFETY: instance.ts refuses a field type that is not one of these five.
        offset += SIZES[field.type as keyof typeof SIZES];
      }

      expect(header).toContain("static_assert(sizeof(" + instance.struct + ") == " + String(offset) + ");");
    }
  });

  test("schema:check passes, and fails when the JSON is edited without regenerating", async () => {
    const generate = async (root: string, ...flags: string[]): Promise<number> =>
      await Bun.spawn(["bun", "tools/schema/generate.ts", ...flags], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_SCHEMA_ROOT: root } }).exited;

    expect(await generate(".", "--check")).toBe(0);

    // The edit goes to a copy: other test files read and copy schema/ while this one runs.
    const root = join(ARTIFACT_DIR, "schema");

    rmSync(root, { recursive: true, force: true });
    cpSync("schema", join(root, "schema"), { recursive: true, filter: (source) => !source.includes("generated") });
    expect(await generate(root)).toBe(0);

    const path = join(root, "schema", "instance.json");
    const original = readFileSync(path, "utf8");

    // Move opacity ahead of the first field: every later offset in the C++ and the WGSL would change.
    // SAFETY: same shape as above; only the order of the fields is changed here.
    const edited = JSON.parse(original) as { instances: { fields: Field[] }[] };
    const fields = edited.instances[0]?.fields ?? [];
    const index = fields.findIndex((field) => field.name === "opacity");
    const [moved] = fields.splice(index, 1);

    // SAFETY: the index came from findIndex on a field that exists, so splice returned it.
    fields.unshift(moved as Field);

    writeFileSync(path, JSON.stringify(edited, null, 2) + "\n");
    expect(await generate(root, "--check")).toBe(1);

    writeFileSync(path, original);
    expect(await generate(root, "--check")).toBe(0);
  }, TIMEOUT_MS);
});

describe("pixel probes", () => {
  for (const scenario of SCENARIOS) {
    test("[gradient-on-stop] a column of pixel centers on a hard stop is the second color, " + scenario.label, async () => {
      const scale = 1.5;
      const { image, tree } = await draw(scenario, "gradient", scale);
      const box = absolute(tree, "hard");
      const column = (box.x + box.width / 2) * scale - 0.5;

      expect(Number.isInteger(column), "the stop at pixel " + String(column) + " does not run through pixel centers").toBe(true);

      for (let y = Math.ceil(box.y * scale); y < Math.floor((box.y + box.height) * scale); y += 1) {
        expect(show(pixelAt(image, column - 1, y)), "left of the stop, row " + String(y)).toBe(show(BLUE));
        expect(show(pixelAt(image, column, y)), "on the stop, row " + String(y)).toBe(show(RED));
      }
    }, TIMEOUT_MS);
  }

  for (const scale of SCALES) {
    test("[border-edge] border at the edge, fill at the center, x" + String(scale), async () => {
      const { image, tree } = await draw(PRIMARY, "border", scale);
      const box = absolute(tree, "box");
      const middle = box.y + box.height / 2;

      expectPixel(image, scale, box.x + 4, middle, RED, 1, "border");
      expectPixel(image, scale, box.x + box.width / 2, middle, BLUE, 1, "fill");
      expectPixel(image, scale, box.x - 2, middle, PAGE, 1, "outside");

      // The border ends at exactly 8 points: the last border pixel and the first fill pixel.
      const edge = Math.round((box.x + 8) * scale);

      expect(near(pixelAt(image, edge - 1, Math.round(middle * scale)), RED, 1)).toBe(true);
      expect(near(pixelAt(image, edge, Math.round(middle * scale)), BLUE, 1)).toBe(true);
    }, TIMEOUT_MS);

    test("[border-wide] [radius-large] [gradient-equal] [shadow-hard], x" + String(scale), async () => {
      const { image, tree } = await draw(PRIMARY, "edges", scale);

      // A 30 point border on a 20 point box: all border, no fill color anywhere.
      const wide = absolute(tree, "wide");

      for (let y = Math.ceil(wide.y * scale); y < Math.floor((wide.y + wide.height) * scale); y += 1) {
        for (let x = Math.ceil(wide.x * scale); x < Math.floor((wide.x + wide.width) * scale); x += 1) {
          expect(near(pixelAt(image, x, y), RED, 1), "wide border pixel " + String(x) + "," + String(y)).toBe(true);
        }
      }

      // Radius 500 on 40 by 40: a circle.
      const circle = absolute(tree, "circle");

      expectPixel(image, scale, circle.x + 0.5, circle.y + 0.5, LIGHT, 2, "circle corner");
      expectPixel(image, scale, circle.x + circle.width - 0.5, circle.y + circle.height - 0.5, LIGHT, 2, "circle corner");
      expectPixel(image, scale, circle.x + 20, circle.y + 1, GREEN, 2, "circle top");
      expectPixel(image, scale, circle.x + 20, circle.y + 20, GREEN, 2, "circle center");
      expectPixel(image, scale, circle.x + 1, circle.y + 20, GREEN, 2, "circle left");

      // Equal stops: every pixel is the first or the second color, none black or transparent.
      for (const key of ["stops", "backwards"]) {
        const box = absolute(tree, key);

        for (let x = Math.ceil(box.x * scale); x < Math.floor((box.x + box.width) * scale); x += 1) {
          const pixel = pixelAt(image, x, Math.round((box.y + 20) * scale));

          expect(near(pixel, BLUE, 2) || near(pixel, RED, 2), key + " pixel " + String(x) + " is " + show(pixel)).toBe(true);
        }
      }

      const stops = absolute(tree, "stops");

      expectPixel(image, scale, stops.x + 10, stops.y + 20, BLUE, 2, "left of the stop");
      expectPixel(image, scale, stops.x + 70, stops.y + 20, RED, 2, "right of the stop");

      // Stops 0.8 then 0.2 are raised to 0.8 and 0.8: the step is at 0.8.
      const backwards = absolute(tree, "backwards");

      expectPixel(image, scale, backwards.x + backwards.width * 0.5, backwards.y + 20, BLUE, 2, "backwards left");
      expectPixel(image, scale, backwards.x + backwards.width * 0.9, backwards.y + 20, RED, 2, "backwards right");

      // Blur 0: a sharp black copy of the box 12 points to the right and down.
      const hard = absolute(tree, "hard");

      expectPixel(image, scale, hard.x + hard.width + 6, hard.y + 30, BLACK, 2, "inside the shadow");
      expectPixel(image, scale, hard.x + hard.width + 6, hard.y + 6, LIGHT, 2, "above the shadow");
      expectPixel(image, scale, hard.x + hard.width + 14, hard.y + 30, LIGHT, 2, "right of the shadow");
      expectPixel(image, scale, hard.x + 30, hard.y + 20, WHITE, 1, "the box covers the shadow");
    }, TIMEOUT_MS);

    test("[shadow-falloff] the shadow fades outward and the box covers it, x" + String(scale), async () => {
      const { image, tree } = await draw(PRIMARY, "shadow", scale);
      const box = absolute(tree, "box");
      const bottom = Math.round((box.y + box.height) * scale);
      const column = Math.round((box.x + box.width / 2) * scale);
      const levels: number[] = [];

      for (let y = bottom; y < Math.round((box.y + box.height + 70) * scale); y += 1) levels.push(pixelAt(image, column, y)[0]);

      for (let index = 1; index < levels.length; index += 1) {
        expect(levels[index] ?? 0, "level " + String(index) + " of " + levels.join(",")).toBeGreaterThanOrEqual(levels[index - 1] ?? 0);
      }

      expect(levels[0] ?? 255, "just below the box").toBeLessThan(150);
      expect(levels.at(-1)).toBe(LIGHT[0]);
      expectPixel(image, scale, box.x + box.width / 2, box.y + box.height / 2, WHITE, 1, "under the box");

      // The same falls off sideways, and the quad is not cut short: the far side of the shadow reaches 3 sigma (36 points).
      const row = Math.round((box.y + box.height / 2) * scale);
      const side: number[] = [];

      for (let x = Math.round((box.x + box.width) * scale); x < Math.round((box.x + box.width + 60) * scale); x += 1) side.push(pixelAt(image, x, row)[0]);

      for (let index = 1; index < side.length; index += 1) expect(side[index] ?? 0).toBeGreaterThanOrEqual(side[index - 1] ?? 0);
      expect(side.at(-1)).toBe(LIGHT[0]);
    }, TIMEOUT_MS);

    test("[opacity] known values and the product through descendants, x" + String(scale), async () => {
      const { image, tree } = await draw(PRIMARY, "opacity", scale);
      const outer = absolute(tree, "outer");
      const inner = absolute(tree, "inner");

      // Half blue over 230: the encoded blend (D-31), not a gamma-correct one.
      expectPixel(image, scale, outer.x + 10, outer.y + 10, [145, 180, 238, 255], 2, "half-opaque parent");

      // The child's own 0.5 times the parent's 0.5 is 0.25 over the half-opaque blue it sits on (D-57: opacity multiplies into
      // descendants, no isolated group): 255 * 0.25 + 145 * 0.75 and so on.
      expectPixel(image, scale, inner.x + 30, inner.y + 30, [172, 135, 178, 255], 3, "child under a half-opaque parent");
      expectPixel(image, scale, outer.x - 10, outer.y - 10, LIGHT, 0, "page");
    }, TIMEOUT_MS);

    test("[alpha] premultiplied blend on encoded values, x" + String(scale), async () => {
      const { image, tree } = await draw(PRIMARY, "alpha", scale);
      const half = absolute(tree, "half");
      const fade = absolute(tree, "fade");

      expectPixel(image, scale, half.x + 30, half.y + 30, [255, 128, 128, 255], 1, "50 percent red over white");

      // Red to a transparent blue over white: no blue tint. The red channel stays 255 and green equals blue.
      for (let x = Math.ceil(fade.x * scale); x < Math.floor((fade.x + fade.width) * scale); x += 1) {
        const pixel = pixelAt(image, x, Math.round((fade.y + 30) * scale));

        expect(pixel[0], "red channel at " + String(x)).toBeGreaterThanOrEqual(254);
        expect(Math.abs(pixel[1] - pixel[2]), "blue tint at " + String(x) + " " + show(pixel)).toBeLessThanOrEqual(1);
      }

      // An antialiased white box edge on black is never brighter than white and has no color cast.
      const edge = absolute(tree, "edge");

      for (let x = Math.floor((edge.x - 2) * scale); x < Math.ceil((edge.x + 3) * scale); x += 1) {
        const pixel = pixelAt(image, x, Math.round((edge.y + 20) * scale));

        expect(pixel[0] <= 255 && Math.abs(pixel[0] - pixel[1]) <= 1 && Math.abs(pixel[1] - pixel[2]) <= 1, "edge pixel " + show(pixel)).toBe(true);
      }
    }, TIMEOUT_MS);
  }

  test("[zero-size] boxes with no area draw nothing", async () => {
    for (const scenario of SCENARIOS) {
      const withZero = await draw(scenario, "zero", 2);
      const without = await draw(scenario, "zero-ref", 2);

      expect(Buffer.compare(Buffer.from(withZero.image.rgba), Buffer.from(without.image.rgba))).toBe(0);
    }
  }, TIMEOUT_MS);
});

describe("[golden] every scene against the checked-in picture", () => {
  const report: Record<string, GoldenDiff> = {};

  for (const scenario of SCENARIOS) {
    for (const scene of SCENES) {
      for (const scale of SCALES) {
        test(scenario.slug + " " + scene + " x" + String(scale), async () => {
          const base = stem(scenario.slug, scene, scale);
          const args = ["--scene", scene, "--scale", String(scale), "--snap", base + ".png", "--tree", base + ".tree.json"];
          const drawn = await runForGolden("scx-paint-lab", args, base + ".png", scenario.environment);
          const golden = join(GOLDEN_DIR, goldenName(scene, scale));
          const diff = expectGolden(drawn, golden, scenario === PRIMARY, scenario.slug + " " + scene + " x" + String(scale));

          report[scenario.slug + "/" + scene + "-x" + String(scale)] = diff;
          writeReport(join(ARTIFACT_DIR, "golden-diff.json"), report);
        }, TIMEOUT_MS);
      }
    }
  }

  test("contact sheet of every scene at 1x and 2x", () => {
    const columns = 4;
    const cell = { width: 640, height: 480 };
    const rows = Math.ceil(SCENES.length / columns);
    const sheet: Image = { width: columns * cell.width, height: rows * cell.height, rgba: new Uint8Array(columns * cell.width * rows * cell.height * 4) };

    SCENES.forEach((scene, index) => {
      const image = loadPng(stem(PRIMARY.slug, scene, 2) + ".png");
      const left = (index % columns) * cell.width;
      const top = Math.floor(index / columns) * cell.height;

      for (let y = 0; y < image.height; y += 1) {
        sheet.rgba.set(image.rgba.subarray(y * image.width * 4, (y + 1) * image.width * 4), ((top + y) * sheet.width + left) * 4);
      }
    });

    writeFileSync(join(ARTIFACT_DIR, "contact-sheet.png"), encodePng(sheet));
    writeFileSync(join(ARTIFACT_DIR, "contact-sheet.txt"), "row-major, 2x: " + SCENES.join(", ") + "\n");
  });
});

describe("[repeat] one scene, ten runs, one picture", () => {
  for (const scenario of SCENARIOS) {
    test(scenario.label, async () => {
      const hashes: string[] = [];

      for (let index = 0; index < REPEATS; index += 1) {
        const path = join(ARTIFACT_DIR, scenario.slug, "repeat-" + String(index) + ".png");
        const result = await runExecutable("scx-paint-lab", ["--scene", "combined", "--scale", "2", "--snap", path], scenario.environment);

        expect(result.code, result.stderr).toBe(0);
        hashes.push(sha256(path));
      }

      writeFileSync(join(ARTIFACT_DIR, "hashes-" + scenario.slug + ".txt"), hashes.join("\n") + "\n");
      expect(new Set(hashes).size, hashes.join("\n")).toBe(1);
    }, TIMEOUT_MS * 2);
  }
});

describe("[capture-option] the window surface is copyable only when a capture is asked for", () => {
  test("a windowed run without a capture draws; with --window-snap it captures", async () => {
    const plain = await runExecutable("scx-paint-lab", ["--scene", "combined", "--frames", "2"], PRIMARY.environment);

    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stderr.toLowerCase()).not.toContain("gpu error");

    const path = join(ARTIFACT_DIR, "window-snap.png");
    const captured = await runExecutable("scx-paint-lab", ["--scene", "combined", "--window-snap", path], PRIMARY.environment);

    expect(captured.code, captured.stderr).toBe(0);
    expect(existsSync(path)).toBe(true);
  }, TIMEOUT_MS);
});
