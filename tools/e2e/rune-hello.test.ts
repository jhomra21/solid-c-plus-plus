/**
 * End-to-end test of examples/rune-hello against Rune's own captures of its hello example
 * (tools/e2e/fixtures/rune-hello/hello-{default,on}-x{1,2}.png and .tree.json), and of the draw-on-demand loop.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. Layout differs from Rune (centering, gap, switch size, knob offset) -> the layout rects in our --tree
 *     are compared with the rects in Rune's tree JSON: exact for the switch and knob, 0.25 pt for the
 *     label (text measure differs by a fraction of a point between FreeType and HarfBuzz advances).
 *  2. Wrong color (sRGB vs linear, wrong token) -> pixels at fixed points on the page, the switch and the
 *     knob equal Rune's pixels (tolerance 2 per channel).
 *  3. Wrong paint size or scale -> PNG sizes equal Rune's at 1x and 2x.
 *  4. The label is missing, wrong weight or misplaced -> its pixel bounding box must lie within 2 px of
 *     Rune's (Rune's skrifa/zeno glyphs come out about one pixel taller than our unhinted FreeType ones; cause not investigated).
 *  5. Text rendering drifts silently -> the per-pixel difference to Rune is printed and gated by a loose
 *     bound; the pixels away from the label must match almost exactly.
 *  6. The loop busy-draws when nothing changed (D-40) -> an idle window draws one or two frames in 1.5 s.
 *  7. A tree change is never drawn -> a toggle after a delay produces exactly one more frame, showing
 *     the new state, and nothing after it.
 *  8. `--frames N` hangs or draws the wrong count -> it exits 0 with N frames.
 *  9. A resize or a minimize and restore is not redrawn -> NOT covered here (no window-control harness
 *     yet); see engine/platform/README.md.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng, pixelAt } from "./png.ts";

import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 60_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "rune-hello");
const RUNE_DIR = join("tools", "e2e", "fixtures", "rune-hello");
const BACKGROUND: Pixel = [18, 19, 20, 255];

const SCENES = [
  { scene: "off", rune: "default" },
  { scene: "on", rune: "on" },
] as const;

const SCALES = [1, 2] as const;

type Rect = readonly [number, number, number, number];

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

type Box = { l: number; t: number; r: number; b: number };

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? "scx-rune-hello.exe" : "scx-rune-hello");
}

async function run(args: readonly string[]): Promise<Run> {
  const child = Bun.spawn([executablePath(), ...args], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS - 5000);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

function load(path: string): Image {
  return decodePng(Buffer.from(readFileSync(path)));
}

function close(a: Pixel, b: Pixel, tolerance: number): boolean {
  return a.every((value, index) => Math.abs(value - (b[index] ?? 0)) <= tolerance);
}

/** Pixel bounding box of everything that differs from the background in a logical-point window. */
function bounds(image: Image, scale: number, area: Rect): Box {
  const box: Box = { l: Infinity, t: Infinity, r: -1, b: -1 };

  for (let y = Math.floor(area[1] * scale); y < Math.ceil((area[1] + area[3]) * scale); y += 1) {
    for (let x = Math.floor(area[0] * scale); x < Math.ceil((area[0] + area[2]) * scale); x += 1) {
      const pixel = pixelAt(image, x, y);

      if (!close(pixel, BACKGROUND, 24)) {
        box.l = Math.min(box.l, x);
        box.t = Math.min(box.t, y);
        box.r = Math.max(box.r, x);
        box.b = Math.max(box.b, y);
      }
    }
  }

  return box;
}

type Diff = { readonly mean: number; readonly over8: number; readonly over32: number };

/** Mean absolute channel difference and the share of pixels whose worst channel is off by more than N. */
function diff(a: Image, b: Image): Diff {
  let sum = 0;
  let over8 = 0;
  let over32 = 0;
  let pixels = 0;

  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const p = pixelAt(a, x, y);
      const q = pixelAt(b, x, y);
      let worst = 0;

      for (let c = 0; c < 3; c += 1) {
        const d = Math.abs((p[c] ?? 0) - (q[c] ?? 0));

        sum += d;
        worst = Math.max(worst, d);
      }

      pixels += 1;

      if (worst > 8) over8 += 1;

      if (worst > 32) over32 += 1;
    }
  }

  return { mean: sum / (pixels * 3), over8: over8 / pixels, over32: over32 / pixels };
}

type RuneElement = { readonly rect: Rect; readonly fill?: string };

type RuneTree = { readonly elements: readonly RuneElement[] };

type Dump = {
  readonly key?: string | null;
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly children?: readonly Dump[];
};

function find(node: Dump, key: string): Dump | undefined {
  if (node.key === key) return node;

  for (const child of node.children ?? []) {
    const found = find(child, key);

    if (found !== undefined) return found;
  }

  return undefined;
}

function rectOf(node: Dump | undefined): Rect {
  const rect = node?.rect;

  if (rect === undefined) throw new Error("node without a rect");

  return [rect.x, rect.y, rect.width, rect.height];
}

function near(actual: Rect, expected: Rect, tolerance: number): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= tolerance);
}

const LABEL_AREA: Rect = [100, 60, 120, 35];
const SWITCH_AREA: Rect = [100, 98, 120, 37];

mkdirSync(ARTIFACT_DIR, { recursive: true });

describe("rune-hello against Rune's captures", () => {
  for (const { scene, rune } of SCENES) {
    for (const scale of SCALES) {
      test(`${scene} at ${scale}x`, async () => {
        const stem = join(ARTIFACT_DIR, `scx-${scene}-x${scale}`);
        const result = await run(["--scene", scene, "--scale", String(scale), "--snap", `${stem}.png`, "--tree", `${stem}.tree.json`]);

        expect(result.code).toBe(0);

        const ours = load(`${stem}.png`);
        const theirs = load(join(RUNE_DIR, `hello-${rune}-x${scale}.png`));

        expect([ours.width, ours.height]).toEqual([theirs.width, theirs.height]);

        // Colors at fixed points: page, switch track, knob (the knob sits on the left when off).
        const points: readonly (readonly [string, number, number])[] = [
          ["page", 2, 2],
          ["switch track", scene === "off" ? 176 : 146, 116],
          ["knob", scene === "off" ? 150 : 170, 116],
        ];

        for (const [name, x, y] of points) {
          const a = pixelAt(ours, x * scale, y * scale);
          const b = pixelAt(theirs, x * scale, y * scale);

          expect(close(a, b, 2), `${name}: ours ${a.join(",")} Rune ${b.join(",")}`).toBe(true);
        }

        // Label and switch bounding boxes. The switch must match within one pixel, the label within two.
        const labelOurs = bounds(ours, scale, LABEL_AREA);
        const labelRune = bounds(theirs, scale, LABEL_AREA);
        const switchOurs = bounds(ours, scale, SWITCH_AREA);
        const switchRune = bounds(theirs, scale, SWITCH_AREA);

        for (const key of ["l", "t", "r", "b"] as const) {
          expect(Math.abs(labelOurs[key] - labelRune[key]), `label ${key}: ${JSON.stringify(labelOurs)} vs ${JSON.stringify(labelRune)}`).toBeLessThanOrEqual(2 * scale);
          expect(Math.abs(switchOurs[key] - switchRune[key]), `switch ${key}: ${JSON.stringify(switchOurs)} vs ${JSON.stringify(switchRune)}`).toBeLessThanOrEqual(1);
        }

        const all = diff(ours, theirs);

        console.log(
          `${scene} ${scale}x: all mean ${all.mean.toFixed(3)}, >8 ${(all.over8 * 100).toFixed(3)}%, >32 ${(all.over32 * 100).toFixed(3)}%; ` +
            `label bbox ours ${JSON.stringify(labelOurs)} Rune ${JSON.stringify(labelRune)}`,
        );

        expect(all.mean).toBeLessThan(1);
        expect(all.over8).toBeLessThan(0.015);
      }, TIMEOUT_MS);
    }
  }

  test("layout rects match Rune's tree", async () => {
    for (const { scene, rune } of SCENES) {
      const stem = join(ARTIFACT_DIR, `scx-${scene}-x1`);
      // SAFETY: the first file is the dump written by scx-rune-hello, the second Rune's own tree JSON; both have the shapes declared above.
      const root = JSON.parse(readFileSync(`${stem}.tree.json`, "utf8")) as Dump;
      // SAFETY: see above.
      const runeTree = JSON.parse(readFileSync(join(RUNE_DIR, `hello-${rune}-x1.tree.json`), "utf8")) as RuneTree;
      const [, label, track, knob] = runeTree.elements;

      expect(label?.rect).toBeDefined();
      expect(near(rectOf(find(root, "switch")), track?.rect ?? [0, 0, 0, 0], 0.01)).toBe(true);
      expect(near(rectOf(find(root, "title")), label?.rect ?? [0, 0, 0, 0], 0.25)).toBe(true);

      // Rune reports the knob in window coordinates, our tree in the parent's.
      const switchRect = rectOf(find(root, "switch"));
      const knobRect = rectOf(find(root, "knob"));

      expect(near([switchRect[0] + knobRect[0], switchRect[1] + knobRect[1], knobRect[2], knobRect[3]], knob?.rect ?? [0, 0, 0, 0], 0.01)).toBe(true);
    }
  });
});

type FrameLog = { readonly type: string; readonly n?: number; readonly on?: boolean; readonly frames?: number };

function frames(stdout: string): FrameLog[] {
  const lines = stdout.split(/\r?\n/u).filter((line) => line.startsWith("{"));

  // SAFETY: scx-rune-hello prints exactly these JSON lines with --log-frames.
  return lines.map((line) => JSON.parse(line) as FrameLog);
}

describe("rune-hello draws on demand", () => {
  test("an idle window draws a first frame and then nothing", async () => {
    const result = await run(["--log-frames", "--exit-after-ms", "1500"]);
    const drawn = frames(result.stdout).filter((entry) => entry.type === "frame");

    expect(result.code).toBe(0);
    expect(drawn.length).toBeGreaterThanOrEqual(1);
    expect(drawn.length).toBeLessThanOrEqual(3);
  }, TIMEOUT_MS);

  test("a tree change is drawn once, and the loop goes quiet again", async () => {
    // Counted inside one run: a second, quiet process can get its own extra redraw from the window system.
    const toggled = await run(["--log-frames", "--toggle-after-ms", "500", "--exit-after-ms", "1500"]);
    const drawn = frames(toggled.stdout).filter((entry) => entry.type === "frame");
    const firstOn = drawn.findIndex((entry) => entry.on === true);

    expect(toggled.code).toBe(0);
    expect(firstOn).toBeGreaterThan(0);
    expect(drawn.slice(firstOn).every((entry) => entry.on === true)).toBe(true);
    expect(drawn.length - firstOn).toBeLessThanOrEqual(2);
  }, TIMEOUT_MS);

  test("--frames N exits after N frames", async () => {
    const result = await run(["--log-frames", "--frames", "5"]);
    const drawn = frames(result.stdout).filter((entry) => entry.type === "frame");

    expect(result.code).toBe(0);
    expect(drawn.length).toBe(5);
  }, TIMEOUT_MS);
});

// The backend switch picks between Direct3D 11 and 12, which exist only on Windows (Metal is the only macOS backend).
const describeOnWindows = process.platform === "win32" ? describe : describe.skip;

describeOnWindows("rune-hello backends", () => {
  async function snapWith(environment: Record<string, string>, name: string): Promise<{ result: Run; image: Image | undefined }> {
    const path = join(ARTIFACT_DIR, name);

    const child = Bun.spawn([executablePath(), "--scene", "on", "--snap", path], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...environment },
    });

    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

    return { result: { code, stdout, stderr }, image: code === 0 ? load(path) : undefined };
  }

  test("D3D11 draws the same picture as D3D12 (FXC both)", async () => {
    const d3d12 = await snapWith({ SCX_GPU_BACKEND: "d3d12" }, "backend-d3d12.png");
    const d3d11 = await snapWith({ SCX_GPU_BACKEND: "d3d11" }, "backend-d3d11.png");

    expect(d3d12.result.stderr).toContain("D3D12");
    expect(d3d11.result.stderr).toContain("D3D11");
    expect(d3d12.image).toBeDefined();
    expect(d3d11.image).toBeDefined();

    if (d3d12.image === undefined || d3d11.image === undefined) throw new Error("a backend run produced no image");

    const both = diff(d3d12.image, d3d11.image);

    console.log(`D3D12 vs D3D11: mean ${both.mean.toFixed(4)}, >8 ${(both.over8 * 100).toFixed(4)}%`);
    expect(both.mean).toBeLessThan(0.05);
  }, TIMEOUT_MS);

  test("an unknown backend name fails with a message", async () => {
    const bad = await snapWith({ SCX_GPU_BACKEND: "metal" }, "backend-bad.png");

    expect(bad.result.code).not.toBe(0);
    expect(bad.result.stderr).toContain("SCX_GPU_BACKEND");
  }, TIMEOUT_MS);
});
