/**
 * End-to-end test of examples/cards (it took over from hello-tree and hello-window in M5, P8; their checks are all here): the real executable builds the scene through the C++ builder, the
 * op writer and the decoder, lays it out with Yoga, paints it and reads it back from an offscreen Dawn
 * target. The test checks the tree dump and the PNG, on the hardware adapter and on WARP, at scale 1 and 2.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. No adapter, or the offscreen target cannot be made: non-zero exit with the reason on stderr -> exit code.
 *  2. The tree dump changes between runs (map order, uninitialized layout, float formatting) -> three runs
 *     must give byte-identical files, and the files must match across adapters and scales (layout is in
 *     logical points, so neither may change it).
 *  3. Wrong layout (Yoga mapping, padding, gap, percent size, absolute offsets, text measure) -> every rect
 *     is compared with the value worked out by hand from the scene in examples/cards/scene.cc.
 *  4. The scale is applied twice, or not at all (layout in pixels, paint in points) -> the PNG must be
 *     logical size x scale and the probes sit at logical position x scale.
 *  5. A fill or the clear color is wrong (sRGB vs linear, wrong node, a rect lost) -> probes inside the
 *     header, each card and the badge, and on the background, against exact colors.
 *  6. Radius ignored or not scaled -> the square card keeps its corner pixel, the round cards lose theirs.
 *  7. Paint order wrong (the badge under the card it overlaps, or all rects before all glyphs) -> a probe
 *     where badge and card overlap must show the badge; the card's label must still be on its card.
 *  8. Text missing or misplaced (measure, baseline, atlas upload) -> white glyph pixels must exist in each
 *     label box and nowhere on the page background.
 *  9. Chunk flushing changes the result (a 64 word op buffer forces the writer to flush while it builds the
 *     scene) -> same tree dump and same pixels as the default buffer.
 * 10. The windowed path breaks (it shares the document and frame renderer with the offscreen one) -> a short
 *     windowed run exits 0 with no GPU error.
 * 11. (from hello-window) The window's picture is at the wrong DPI scale: logical points drawn as pixels, or the window not rescaled
 *     -> the screenshot of a real window is as wide as the window's pixels and round(640 * scale), the probes hit at logical x scale, and
 *     the first card's left edge sits at 16 * scale.
 * 12. (from hello-window) The window's screenshot has row padding or a shear (readback rows padded to 256 bytes read as tight)
 *     -> the rounded corner probes sit at exact pixels on many rows and would hit the wrong colors.
 * 13. (from hello-window) The label is clipped or truncated in a real window -> each label has its glyphs inside its own box, and none are
 *     on the background.
 * 14. (from hello-window) No adapter: the program says so and exits non-zero -> covered for every example by the usage tests of
 *     engine/scx/README.md (the failure table); the WARP adapter keeps a machine without a GPU on a path.
 * 15. A frame whose changes no mutation marked (incremental damage) -> every run here has SCX_DAMAGE_CHECK=1, so the frame fails with the node named.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng, pixelAt } from "./png.ts";

import type { Image, Pixel } from "./png.ts";

const TOLERANCE = 2;
const TIMEOUT_MS = 60_000;
const LOGICAL = { width: 640, height: 400 } as const;
const ARTIFACT_DIR = join("artifacts", "e2e", "cards");
const PLATFORM = process.platform === "darwin" ? "mac" : "win";

const BACKGROUND: Pixel = [0x16, 0x18, 0x1d, 255];
const HEADER: Pixel = [0x1f, 0x29, 0x37, 255];
const BLUE: Pixel = [0x3b, 0x82, 0xf6, 255];
const GREEN: Pixel = [0x22, 0xc5, 0x5e, 255];
const ORANGE: Pixel = [0xf9, 0x73, 0x16, 255];
const RED: Pixel = [0xef, 0x44, 0x44, 255];

type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

type DumpNode = {
  readonly id: number;
  readonly type: string;
  readonly key?: string | null;
  readonly text?: string;
  readonly rect?: Rect;
  readonly props?: Record<string, number | string>;
  readonly children?: readonly DumpNode[];
};

/**
 * Rects worked out by hand from scene.cc, relative to the parent, in logical points at 640 x 400:
 * the page fills the window; the header is 56 high with 16 padding; the cards row follows it with
 * 16 padding and a gap of 16, so card k sits at x = 16 + 196 k and y = 16, each 180 x 200; the
 * badge is absolute at 150, 100 and 56 x 28.
 */
const EXPECTED_RECTS: readonly (readonly [string, Rect])[] = [
  ["page", { x: 0, y: 0, width: 640, height: 400 }],
  ["header", { x: 0, y: 0, width: 640, height: 56 }],
  ["cards", { x: 0, y: 56, width: 640, height: 232 }],
  ["card-blue", { x: 16, y: 16, width: 180, height: 200 }],
  ["card-green", { x: 212, y: 16, width: 180, height: 200 }],
  ["card-orange", { x: 408, y: 16, width: 180, height: 200 }],
  ["badge", { x: 150, y: 100, width: 56, height: 28 }],
];

/** A probe in logical points, with the color it must have. */
type Probe = { readonly name: string; readonly x: number; readonly y: number; readonly expected: Pixel };

const PROBES: readonly Probe[] = [
  { name: "background below the cards", x: 5, y: 350, expected: BACKGROUND },
  { name: "background right of the cards", x: 630, y: 200, expected: BACKGROUND },
  { name: "header right of the title", x: 400, y: 10, expected: HEADER },
  { name: "blue card", x: 100, y: 200, expected: BLUE },
  { name: "green card", x: 300, y: 200, expected: GREEN },
  { name: "orange card", x: 500, y: 200, expected: ORANGE },
  { name: "badge, left cap", x: 153, y: 114, expected: RED },
  { name: "badge, over the gap between cards", x: 200, y: 114, expected: RED },
  { name: "badge over the blue card it overlaps", x: 185, y: 102, expected: RED },
  { name: "blue card just below the badge", x: 185, y: 140, expected: BLUE },
  { name: "square corner of the orange card", x: 429, y: 73, expected: ORANGE },
  { name: "rounded corner of the green card", x: 213, y: 73, expected: BACKGROUND },
  { name: "rounded corner of the blue card", x: 17, y: 73, expected: BACKGROUND },
];

/** Where each label's glyphs must be: inside these boxes, in logical points. */
const LABEL_BOXES: readonly (readonly [string, Rect])[] = [
  ["Blue", { x: 28, y: 84, width: 60, height: 24 }],
  ["Green", { x: 224, y: 84, width: 70, height: 24 }],
  ["Orange", { x: 420, y: 84, width: 80, height: 24 }],
];

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

type Scenario = { readonly label: string; readonly slug: string; readonly environment: Readonly<Record<string, string>> };

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? "scx-cards.exe" : "scx-cards");
}

async function runHello(args: readonly string[], environment: Readonly<Record<string, string>>): Promise<Run> {
  const child = Bun.spawn([executablePath(), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...environment },
  });

  const timer = setTimeout(() => child.kill(), TIMEOUT_MS - 5000);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

function adapterLine(stderr: string): string {
  return stderr.split(/\r?\n/u).find((line) => line.includes("adapter ")) ?? "(no adapter line)";
}

function closeTo(actual: Pixel, expected: Pixel): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= TOLERANCE);
}

function isWhite(pixel: Pixel): boolean {
  return pixel[0] >= 200 && pixel[1] >= 200 && pixel[2] >= 200;
}

function findNode(node: DumpNode, key: string): DumpNode | undefined {
  if (node.key === key) return node;

  for (const child of node.children ?? []) {
    const found = findNode(child, key);

    if (found !== undefined) return found;
  }

  return undefined;
}

function whiteCount(image: Image, scale: number, box: Rect): number {
  let count = 0;

  for (let y = Math.floor(box.y * scale); y < Math.ceil((box.y + box.height) * scale); y += 1) {
    for (let x = Math.floor(box.x * scale); x < Math.ceil((box.x + box.width) * scale); x += 1) {
      if (isWhite(pixelAt(image, x, y))) count += 1;
    }
  }

  return count;
}

function labelPixelsOutsideLabels(image: Image, scale: number): number {
  const rowsAboveCards = Math.floor(56 * scale);
  let count = 0;

  for (let y = rowsAboveCards + Math.floor(250 * scale); y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (isWhite(pixelAt(image, x, y))) count += 1;
    }
  }

  return count;
}

const HARDWARE: Scenario = { label: "hardware adapter", slug: "hardware", environment: {} };
const WARP: Scenario = { label: "WARP adapter", slug: "warp", environment: { SCX_GPU_ADAPTER: "warp" } };

/** macOS has no software adapter, so WARP runs on Windows only. */
const SCENARIOS: readonly Scenario[] = process.platform === "darwin" ? [HARDWARE] : [HARDWARE, WARP];

function readDump(path: string): DumpNode {
  // SAFETY: the file was written by scx-cards, whose dump has exactly the DumpNode shape.
  return JSON.parse(readFileSync(path, "utf8")) as DumpNode;
}

function firstChild(node: DumpNode | undefined): DumpNode {
  const child = node?.children?.[0];

  if (child === undefined) throw new Error("the node has no child");

  return child;
}

function rectOf(node: DumpNode): Rect {
  if (node.rect === undefined) throw new Error("the node has no rect");

  return node.rect;
}

function expectLabelRects(root: DumpNode): void {
  const title = rectOf(firstChild(firstChild(firstChild(root))));

  expect(title.x).toBe(16);
  expect(title.width).toBeGreaterThan(100);

  for (const key of ["card-blue", "card-green", "card-orange"]) {
    const label = rectOf(firstChild(findNode(root, key)));

    expect([label.x, label.y, label.width]).toEqual([12, 12, 156]);
    expect(label.height).toBeGreaterThan(18);
    expect(label.height).toBeLessThan(26);
  }
}

function wrongProbes(image: Image, scale: number): string[] {
  return PROBES.flatMap((probe) => {
    const actual = pixelAt(image, Math.floor(probe.x * scale), Math.floor(probe.y * scale));

    return closeTo(actual, probe.expected) ? [] : [probe.name];
  });
}

type Snapshot = { readonly run: Run; readonly png: string; readonly json: string };

const snapshots = new Map<string, Promise<Snapshot>>();

function snapshot(scenario: Scenario, scale: number, extra: readonly string[] = [], suffix = ""): Promise<Snapshot> {
  const name = `${PLATFORM}-${scenario.slug}-${scale}x${suffix}`;
  const cached = snapshots.get(name);

  if (cached !== undefined) return cached;
  const png = join(ARTIFACT_DIR, `${name}.png`);
  const json = join(ARTIFACT_DIR, `${name}.json`);
  const args = ["--snap", png, "--tree", json, "--size", `${LOGICAL.width}x${LOGICAL.height}`, "--scale", String(scale), ...extra];

  const made = (async (): Promise<Snapshot> => {
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    const run = await runHello(args, scenario.environment);

    console.log(`[${name}] ${adapterLine(run.stderr)}`);

    return { run, png, json };
  })();

  snapshots.set(name, made);

  return made;
}

describe.each(SCENARIOS.map((scenario) => [scenario.label, scenario] as const))("%s", (_label, scenario) => {
  test("exits 0 with no GPU error", async () => {
    const { run } = await snapshot(scenario, 1);

    expect(run.stderr.includes("GPU error")).toBe(false);
    expect(run.code).toBe(0);

    if (process.platform === "darwin") expect(adapterLine(run.stderr)).toContain("Metal");
  }, TIMEOUT_MS);

  test("the tree dump is byte-identical over three runs", async () => {
    const first = await snapshot(scenario, 1);
    const dumps = [readFileSync(first.json, "utf8")];

    for (const run of [2, 3]) {
      const path = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-again-${run}.json`);
      const result = await runHello(["--tree", path, "--size", `${LOGICAL.width}x${LOGICAL.height}`], scenario.environment);

      expect(result.code).toBe(0);
      dumps.push(readFileSync(path, "utf8"));
    }

    expect(dumps[1]).toBe(dumps[0]);
    expect(dumps[2]).toBe(dumps[0]);
  }, TIMEOUT_MS);

  test("layout rects match the hand-computed values", async () => {
    const { json } = await snapshot(scenario, 1);
    const root = readDump(json);

    for (const [key, rect] of EXPECTED_RECTS) expect(findNode(root, key)?.rect).toEqual(rect);
    expectLabelRects(root);
  }, TIMEOUT_MS);

  test("the tree dump does not depend on the scale", async () => {
    const one = await snapshot(scenario, 1);
    const two = await snapshot(scenario, 2);

    expect(readFileSync(two.json, "utf8")).toBe(readFileSync(one.json, "utf8"));
  }, TIMEOUT_MS);

  test("the tree dump is the same on every adapter", async () => {
    const hardware = await snapshot(HARDWARE, 1);
    const here = await snapshot(scenario, 1);

    expect(readFileSync(here.json, "utf8")).toBe(readFileSync(hardware.json, "utf8"));
  }, TIMEOUT_MS);

  describe.each([1, 2])("at scale %ix", (scale) => {
    test("the PNG is at device size", async () => {
      const { png } = await snapshot(scenario, scale);
      const image = decodePng(Buffer.from(readFileSync(png)));

      expect(image.width).toBe(LOGICAL.width * scale);
      expect(image.height).toBe(LOGICAL.height * scale);
    }, TIMEOUT_MS);

    test("fills, corners, badge and paint order are where the tree says", async () => {
      const { png } = await snapshot(scenario, scale);
      const image = decodePng(Buffer.from(readFileSync(png)));

      expect(wrongProbes(image, scale)).toEqual([]);
    }, TIMEOUT_MS);

    test("each label has its glyphs on its card, and none are on the background", async () => {
      const { png } = await snapshot(scenario, scale);
      const image = decodePng(Buffer.from(readFileSync(png)));

      for (const [name, box] of LABEL_BOXES) {
        expect(whiteCount(image, scale, box), name).toBeGreaterThan(30 * scale);
      }

      expect(labelPixelsOutsideLabels(image, scale)).toBe(0);
    }, TIMEOUT_MS);
  });

  test("a 64 word op buffer flushes chunks and changes nothing", async () => {
    const plain = await snapshot(scenario, 1);
    const chunked = await snapshot(scenario, 1, ["--op-words", "64"], "-chunked");

    expect(chunked.run.code).toBe(0);
    expect(readFileSync(chunked.json, "utf8")).toBe(readFileSync(plain.json, "utf8"));
    expect(Buffer.compare(readFileSync(chunked.png), readFileSync(plain.png))).toBe(0);
  }, TIMEOUT_MS);
});

describe.each(SCENARIOS.map((scenario) => [scenario.label, scenario] as const))("windowed mode on the %s", (_label, scenario) => {
  test("draws five frames in a real window and exits 0", async () => {
    const run = await runHello(["--frames", "5"], scenario.environment);

    expect(run.stderr.includes("GPU error")).toBe(false);
    expect(run.code).toBe(0);
  }, TIMEOUT_MS);

  test("the window's own picture is at the window's device scale, with the scene where the tree says", async () => {
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    const png = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-window.png`);
    const run = await runHello(["--window-snap", png, "--log-frames"], scenario.environment);

    expect(run.stderr.includes("GPU error")).toBe(false);
    expect(run.code).toBe(0);

    // SAFETY: the runner prints this line with --log-frames (engine/scx/README.md).
    const frame = JSON.parse(run.stdout.split(/\r?\n/u).find((line) => line.includes('"type":"frame"')) ?? "{}") as { w?: number; h?: number; scale?: number };
    const scale = frame.scale ?? 0;
    const image = decodePng(Buffer.from(readFileSync(png)));

    expect(scale).toBeGreaterThan(0);
    expect([image.width, image.height]).toEqual([frame.w ?? -1, frame.h ?? -1]);
    expect(image.width).toBe(Math.round(LOGICAL.width * scale));

    // The first card's left edge: background just left of 16 points, the card's fill just right of it.
    const row = Math.round(200 * scale);
    const edge = Math.round(16 * scale);

    expect(closeTo(pixelAt(image, edge - 3, row), BACKGROUND)).toBe(true);
    expect(closeTo(pixelAt(image, edge + 3, row), BLUE)).toBe(true);
    expect(wrongProbes(image, scale)).toEqual([]);

    for (const [name, box] of LABEL_BOXES) expect(whiteCount(image, scale, box), name).toBeGreaterThan(30 * scale);

    expect(labelPixelsOutsideLabels(image, scale)).toBe(0);
  }, TIMEOUT_MS);
});
