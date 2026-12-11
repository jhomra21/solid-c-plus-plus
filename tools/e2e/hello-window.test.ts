/**
 * End-to-end test of examples/hello-window: the real executable opens a real window, Dawn draws it, and
 * the test reads the pixels back from the PNG the program wrote.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. No adapter: no GPU and no WARP. The program exits non-zero and says so on stderr -> exit code check.
 *     The WARP test runs with SCX_GPU_ADAPTER=warp, so a machine without a GPU still has a path.
 *  2. Surface lost or outdated, for example after a resize: the frame is skipped or an error is reported
 *     -> exit code 0 and no PNG would fail. The renderer reconfigures the surface whenever the frame size
 *     differs from the configured size, and the window sends a resize event at creation (DPI correction).
 *  3. Black frame (nothing drawn, wrong clear, swap chain not presented) -> the corner must be #16181d.
 *  4. Wrong DPI scaling (logical points drawn as pixels, or the window not rescaled)
 *     -> PNG width must be 800 * scale and the rectangle edge must sit at 220 * scale.
 *  5. Text missing (atlas not uploaded, shader sampling the wrong texel) -> white pixel count in the text box.
 *  6. Text clipped or truncated (quad too small, atlas bleed, a glyph dropped) -> the white pixels must span
 *     a minimum width, start near the left padding, and stay inside the rectangle.
 *  7. Color-space mismatch (sRGB values blended or written as linear) -> the fill must be #3b82f6 and the
 *     background #16181d to within the tolerance below. A linear/sRGB error moves them by 30 or more.
 *  8. Readback row padding (rows padded to 256 bytes read as tightly packed) -> the image would shear, so the
 *     rounded corner probes, which sit at exact pixels on many rows, would hit the wrong colors.
 *
 * macOS adds these (the Metal path), each caught by the check named:
 *
 *  9. No Metal device: the program exits non-zero and says so -> exit code check. There is no software
 *     adapter on macOS, so SCX_GPU_ADAPTER=warp is not run there.
 * 10. Layer size not matching drawable size (the CAMetalLayer and the surface disagree): the frame is
 *     stretched, so the rectangle edge and the rounded corner probes move -> edge and probe checks.
 * 11. Retina scale wrong (the window reports 1 on a 2x display, or the layer keeps the old scale): the PNG
 *     would be 800 wide instead of 800 * scale, or the edge would sit at the wrong pixel -> size and edge checks.
 *     The expected size comes from the scale the program reports, never from a constant.
 * 12. Resize during present, and the window closed while rendering: both need a user acting on a window, so
 *     they are not scripted here. The run loop never presents after is_open() turns false; the exit code
 *     and the "GPU error" check catch a device-lost or validation error from either.
 * 13. Color-space mismatch on the CAMetalLayer (colorspace or pixelFormat other than sRGB BGRA8Unorm):
 *     the screenshot is a readback of the texture, so it cannot see how the display interprets the
 *     layer. The fill and background checks catch a wrong pixel format or blending; the layer's sRGB tag
 *     is verified only by reading cocoa_window.mm.
 * 14. The window opens on a Mac without a window server session (plain ssh): window creation fails and the
 *     program exits non-zero -> exit code check.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { decodePng, pixelAt } from "./png.ts";

import type { Image, Pixel } from "./png.ts";

/**
 * Allowed difference per channel. Flat colors are exact on every adapter we have seen (hardware and WARP
 * both give 0). The tolerance of 2 absorbs 8-bit rounding differences between GPU drivers without hiding a
 * real color-space bug, which changes channels by tens.
 */
const TOLERANCE = 2;
const BACKGROUND: Pixel = [0x16, 0x18, 0x1d, 255];
const FILL: Pixel = [0x3b, 0x82, 0xf6, 255];
const LOGICAL = { width: 800, height: 500 } as const;
const RECT = { left: 220, top: 170, right: 580, bottom: 330 } as const;

/** Where the 24 px label sits: 24 pt inside the rectangle's top left corner, with room around it. */
const TEXT_BOX = { left: 236, top: 186, right: 420, bottom: 236 } as const;

/** The glyphs of "Hello from scx" cover roughly 600 device pixels at scale 1; this is far below that. */
const MIN_WHITE_PIXELS_AT_SCALE_ONE = 150;
const MIN_TEXT_WIDTH = 120;
const WHITE_CHANNEL = 200;
const TIMEOUT_MS = 60_000;

const PROBES = [
  { name: "background at the window corner", x: 2, y: 2, expected: BACKGROUND },
  { name: "background at the opposite corner", x: 797, y: 497, expected: BACKGROUND },
  { name: "fill above the label, on the rectangle's center column", x: 400, y: 200, expected: FILL },
  { name: "fill below the label, at the rectangle's center", x: 400, y: 250, expected: FILL },
  { name: "fill just inside the rounded corner", x: 230, y: 180, expected: FILL },
  { name: "background just outside the top left rounded corner", x: 221, y: 171, expected: BACKGROUND },
  { name: "background just outside the bottom right rounded corner", x: 578, y: 328, expected: BACKGROUND },
] as const;

const PLATFORM_PNG = process.platform === "darwin" ? "mac" : "win";
const ARTIFACT_DIR = join("artifacts", "e2e", "hello-window");

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

type Probe = { readonly px: number; readonly py: number; readonly rgba: Pixel };

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? "scx-hello-window.exe" : "scx-hello-window");
}

function probeArgument(): string {
  return PROBES.map((probe) => `${probe.x},${probe.y}`).join(";");
}

async function runHello(screenshot: string, environment: Record<string, string>): Promise<Run> {
  const child = Bun.spawn([executablePath(), "--frames", "5", "--screenshot", screenshot, "--probe", probeArgument()], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...environment },
  });

  const timer = setTimeout(() => child.kill(), TIMEOUT_MS - 5000);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

function adapterLine(stderr: string): string {
  return stderr.split(/\r?\n/u).find((line) => line.includes("adapter ")) ?? "(no adapter line)";
}

type WindowScale = { readonly scale: number; readonly width: number; readonly height: number };

function readScale(stdout: string): WindowScale {
  const match = /"scale":([0-9.]+),"pixels":\[(\d+),(\d+)\]/u.exec(stdout);

  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) throw new Error(`no window line in: ${stdout}`);

  return { scale: Number(match[1]), width: Number(match[2]), height: Number(match[3]) };
}

function readProbes(stdout: string): Probe[] {
  const pattern = /"px":(\d+),"py":(\d+),"rgba":\[(\d+),(\d+),(\d+),(\d+)\]/gu;

  return [...stdout.matchAll(pattern)].map((match) => ({
    px: Number(match[1]),
    py: Number(match[2]),
    rgba: [Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])],
  }));
}

function closeTo(actual: Pixel, expected: Pixel): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= TOLERANCE);
}

function isWhite(pixel: Pixel): boolean {
  return pixel[0] >= WHITE_CHANNEL && pixel[1] >= WHITE_CHANNEL && pixel[2] >= WHITE_CHANNEL;
}

type WhiteStats = { count: number; minX: number; maxX: number };

function whiteStatsIn(image: Image, scale: number, box: { left: number; top: number; right: number; bottom: number }): WhiteStats {
  const stats: WhiteStats = { count: 0, minX: Number.POSITIVE_INFINITY, maxX: Number.NEGATIVE_INFINITY };

  for (let y = Math.floor(box.top * scale); y < Math.ceil(box.bottom * scale); y += 1) {
    for (let x = Math.floor(box.left * scale); x < Math.ceil(box.right * scale); x += 1) {
      if (isWhite(pixelAt(image, x, y))) {
        stats.count += 1;
        stats.minX = Math.min(stats.minX, x / scale);
        stats.maxX = Math.max(stats.maxX, x / scale);
      }
    }
  }

  return stats;
}

function whitePixelsOutsideRect(image: Image, scale: number): number {
  let count = 0;

  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const inside = x >= RECT.left * scale && x < RECT.right * scale && y >= RECT.top * scale && y < RECT.bottom * scale;

      if (!inside && isWhite(pixelAt(image, x, y))) count += 1;
    }
  }

  return count;
}

function describeScenario(label: string, environment: Record<string, string>, skipReason?: string): void {
  if (skipReason !== undefined) {
    console.log(`[${label}] skipped: ${skipReason}`);
    describe.skip(label, () => {
      test(skipReason, () => {});
    });

    return;
  }

  describe(label, () => {
    const png = join(ARTIFACT_DIR, label === "hardware adapter" ? `${PLATFORM_PNG}.png` : `${PLATFORM_PNG}-warp.png`);
    let run: Run | undefined;

    const ran = async (): Promise<Run> => {
      if (run !== undefined) return run;
      mkdirSync(ARTIFACT_DIR, { recursive: true });
      rmSync(png, { force: true });
      run = await runHello(png, environment);
      console.log(`[${label}] ${adapterLine(run.stderr)}`);
      console.log(run.stdout.trim());

      return run;
    };

    test("exits 0 with no GPU error and writes the screenshot", async () => {
      const result = await ran();

      if (process.platform === "darwin") expect(adapterLine(result.stderr)).toContain("Metal");

      expect(result.stderr.includes("GPU error")).toBe(false);
      expect(result.code).toBe(0);
      expect(existsSync(png)).toBe(true);
    }, TIMEOUT_MS);

    test("the PNG is at device resolution for the window's scale", async () => {
      const result = await ran();
      const { scale, width, height } = readScale(result.stdout);
      const image = decodePng(readFileSync(png));

      expect(image.width).toBeGreaterThanOrEqual(LOGICAL.width);
      expect(image.height).toBeGreaterThanOrEqual(LOGICAL.height);
      expect(image.width).toBe(width);
      expect(image.height).toBe(height);
      expect(image.width).toBe(Math.round(LOGICAL.width * scale));
    }, TIMEOUT_MS);

    test("probes and PNG agree with the expected colors", async () => {
      const result = await ran();
      const { scale } = readScale(result.stdout);
      const image = decodePng(readFileSync(png));
      const probes = readProbes(result.stdout);

      expect(probes.length).toBe(PROBES.length);

      PROBES.forEach((probe, index) => {
        const reported = probes[index];

        if (reported === undefined) throw new Error("missing probe output");
        const fromPng = pixelAt(image, reported.px, reported.py);

        expect([probe.name, reported.px, reported.py]).toEqual([probe.name, Math.round(probe.x * scale), Math.round(probe.y * scale)]);
        expect([probe.name, closeTo(reported.rgba, probe.expected)]).toEqual([probe.name, true]);
        expect([probe.name, closeTo(fromPng, probe.expected)]).toEqual([probe.name, true]);
      });
    }, TIMEOUT_MS);

    test("the rectangle edge sits at its logical position (DPI scaling)", async () => {
      const result = await ran();
      const { scale } = readScale(result.stdout);
      const image = decodePng(readFileSync(png));
      const row = Math.round(250 * scale);
      const left = Math.round(RECT.left * scale);

      expect(closeTo(pixelAt(image, left - 3, row), BACKGROUND)).toBe(true);
      expect(closeTo(pixelAt(image, left + 3, row), FILL)).toBe(true);
    }, TIMEOUT_MS);

    test("the label is drawn, complete, and inside the rectangle", async () => {
      const result = await ran();
      const { scale } = readScale(result.stdout);
      const image = decodePng(readFileSync(png));
      const stats = whiteStatsIn(image, scale, TEXT_BOX);

      expect(stats.count).toBeGreaterThanOrEqual(MIN_WHITE_PIXELS_AT_SCALE_ONE * scale * scale);
      expect(stats.maxX - stats.minX).toBeGreaterThanOrEqual(MIN_TEXT_WIDTH);
      expect(stats.minX).toBeGreaterThanOrEqual(RECT.left);
      expect(stats.maxX).toBeLessThan(RECT.right);
      expect(whitePixelsOutsideRect(image, scale)).toBe(0);
    }, TIMEOUT_MS);
  });
}

describeScenario("hardware adapter", {});

// The no-GPU path: the same frame must come out of the D3D12 WARP software adapter. macOS has no such adapter.
describeScenario(
  "software adapter (WARP)",
  { SCX_GPU_ADAPTER: "warp" },
  process.platform === "darwin" ? "macOS has no software GPU adapter; Metal needs a GPU" : undefined,
);

afterAll(() => {
  console.log(`screenshots: ${ARTIFACT_DIR}`);
});
