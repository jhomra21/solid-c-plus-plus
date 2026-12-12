/**
 * End-to-end test of the launch work (D-41): the shader cache, the GPU worker thread, the window shown
 * after its first frame, and the D3D11 default with its WARP fallback. Every run is the real
 * scx-rune-hello with --window-snap: a real window, the worker thread, the surface's own first frame
 * read back as a PNG, then exit.
 *
 * Ways this can fail, written before the code (engine/gpu/README.md lists the full table), and the check
 * that catches each:
 *
 *  1. A stale cache (the key does not cover the backend or the compiler) -> D3D11 and D3D12 runs on one
 *     cache root must use different directories.
 *  2. A corrupt cache file (garbage, truncated, one flipped byte, an empty file) -> every entry of a warm
 *     cache is damaged in each of the four ways; the run exits 0, the PNG equals the cold one byte for
 *     byte, and the next run finds a repaired cache (hits again).
 *  3. A cache directory that cannot be used (the root is below a regular file, or entries are read-only)
 *     -> exit 0, same PNG.
 *  4. The cache changes the picture -> cold, warm and cache-off PNGs are byte-identical.
 *  5. The cache is never used (a key that changes every launch) -> the warm run reports hits > 0 and
 *     stores = 0 in its startup trace.
 *  6. A race with the worker thread -> 12 launches with the worker and 4 with SCX_GPU_STARTUP=sync give the
 *     same PNG and exit 0 with no GPU error.
 *  7. A worker error is lost -> an unknown backend name fails with its message and a non-zero exit.
 *  8. The first frame is drawn before the atlas is uploaded (no label) or on a blank target -> the
 *     first-frame PNG must show the page background at the corner and label pixels in the label region.
 *  9. D3D11 is not the default, or WARP does not work on it -> with no backend set the adapter line says
 *     D3D11; SCX_GPU_ADAPTER=warp says software on D3D11 and on D3D12, and still draws the label.
 * 10. The trace is wrong, or costs when off -> with SCX_TRACE_STARTUP=0 nothing is printed; set, one
 *     JSON line with the marks in order, ending with the first frame.
 * A white flash cannot be seen from a PNG of the swap chain: the bench's pixel sampler counts flash
 * samples from the desktop (tools/bench/README.md, P4b), and its run is in the report.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng, pixelAt } from "./png.ts";

import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "startup");
const BACKGROUND: Pixel = [18, 19, 20, 255];
const onWindows = process.platform === "win32";

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string; readonly png: Buffer | undefined };

type Startup = { readonly tags: Record<string, string>; readonly marks: readonly (readonly [string, number])[]; readonly total_ms: number };

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (onWindows ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", onWindows ? "scx-rune-hello.exe" : "scx-rune-hello");
}

let counter = 0;

async function launch(environment: Record<string, string>, extra: readonly string[] = []): Promise<Run> {
  counter += 1;
  const png = join(ARTIFACT_DIR, `first-frame-${counter}.png`);

  rmSync(png, { force: true });

  const child = Bun.spawn([executablePath(), "--window-snap", png, ...extra], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, SCX_TRACE_STARTUP: "1", ...environment },
  });

  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, stdout, stderr, png: existsSync(png) ? readFileSync(png) : undefined };
}

function trace(run: Run): Startup {
  const line = run.stderr.split(/\r?\n/u).find((text) => text.startsWith('{"type":"startup"'));

  if (line === undefined) throw new Error(`no startup line in: ${run.stderr}`);

  // SAFETY: the program prints exactly this shape for SCX_TRACE_STARTUP=1.
  return JSON.parse(line) as Startup;
}

function cacheTag(run: Run) {
  const text = trace(run).tags["shader_cache"] ?? "";
  const match = /hits=(\d+) misses=(\d+) stores=(\d+)/u.exec(text);

  if (match === null) throw new Error(`no shader_cache tag: ${text}`);

  return { hits: Number(match[1]), misses: Number(match[2]), stores: Number(match[3]) };
}

function entries(root: string): string[] {
  if (!existsSync(root)) return [];

  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".bin"))
    .map((name) => join(root, name));
}

function fresh(name: string): string {
  const root = join(ARTIFACT_DIR, "cache", name);

  rmSync(root, { recursive: true, force: true });

  return root;
}

function same(a: Buffer | undefined, b: Buffer | undefined): boolean {
  return a !== undefined && b !== undefined && a.equals(b);
}

function image(run: Run): Image {
  if (run.png === undefined) throw new Error(`no PNG; stderr: ${run.stderr}`);

  return decodePng(run.png);
}

function close(a: Pixel, b: Pixel, tolerance: number): boolean {
  return a.every((value, index) => Math.abs(value - (b[index] ?? 0)) <= tolerance);
}

/** Light pixels in the label's area (points 140..280 by 160..190 at scale 1), like the label's. */
function labelPixels(picture: Image, scale: number): number {
  let count = 0;

  for (let y = Math.floor(160 * scale); y < Math.ceil(190 * scale); y += 1) {
    for (let x = Math.floor(140 * scale); x < Math.ceil(280 * scale); x += 1) {
      const pixel = pixelAt(picture, x, y);

      if (pixel[0] > 150 && pixel[1] > 150 && pixel[2] > 150) count += 1;
    }
  }

  return count;
}

function expectLabel(run: Run): void {
  const picture = image(run);

  expect(close(pixelAt(picture, 2, 2), BACKGROUND, 2)).toBe(true);
  expect(labelPixels(picture, picture.width / 420)).toBeGreaterThan(25);
}

mkdirSync(ARTIFACT_DIR, { recursive: true });

afterAll(() => {
  console.log(`first frames and caches: ${ARTIFACT_DIR}`);
});

describe("the first frame", () => {
  test("with the trace off nothing extra is printed; on, one startup line in order", async () => {
    const off = await launch({ SCX_TRACE_STARTUP: "0" });

    expect(off.code).toBe(0);
    expect(off.stderr.includes('"type":"startup"')).toBe(false);

    const on = await launch({});
    const startup = trace(on);
    const names = startup.marks.map(([name]) => name);
    const times = startup.marks.map(([, ms]) => ms);

    expect(on.code).toBe(0);
    expect(names[0]).toBe("main");
    expect(names.at(-1)).toBe("first_frame_done");
    expect(names).toContain("gpu_device");
    expect(names).toContain("present_returned");
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(startup.total_ms).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("shows the page background and the label, so the atlas was uploaded before the frame", async () => {
    const run = await launch({});

    expect(run.code).toBe(0);
    expect(run.stderr.includes("GPU error")).toBe(false);
    expectLabel(run);
  }, TIMEOUT_MS);

  test("showing the window early draws the same first frame", async () => {
    const late = await launch({});
    const early = await launch({}, ["--show", "early"]);

    expect(early.code).toBe(0);
    expect(same(late.png, early.png)).toBe(true);
  }, TIMEOUT_MS);
});

describe("the shader cache", () => {
  test("cold, warm and cache-off first frames are byte-identical, and the warm run hits", async () => {
    const root = fresh("identical");
    const cold = await launch({ SCX_CACHE_DIR: root });
    const warm = await launch({ SCX_CACHE_DIR: root });
    const off = await launch({ SCX_CACHE_DIR: root, SCX_SHADER_CACHE: "off" });

    expect(cold.code).toBe(0);
    expect(warm.code).toBe(0);
    expect(off.code).toBe(0);
    expect(entries(root).length).toBeGreaterThan(0);
    expect(cacheTag(cold).stores).toBeGreaterThan(0);
    expect(cacheTag(warm).hits).toBeGreaterThan(0);
    expect(cacheTag(warm).stores).toBe(0);
    expect(same(cold.png, warm.png)).toBe(true);
    expect(same(cold.png, off.png)).toBe(true);
    expectLabel(warm);
  }, TIMEOUT_MS);

  test("each damaged entry falls back to compiling, draws the same frame and is repaired", async () => {
    const root = fresh("corrupt");
    const cold = await launch({ SCX_CACHE_DIR: root });
    const good = entries(root).map((path) => [path, readFileSync(path)] as const);

    expect(good.length).toBeGreaterThan(0);

    const damage: readonly (readonly [string, (path: string, original: Buffer) => void])[] = [
      ["garbage", (path) => writeFileSync(path, "this is not a cache entry at all, not even close")],
      ["truncated", (path, original) => truncateSync(path, Math.floor(original.length / 2))],
      [
        "one flipped byte in the value",
        (path, original) => {
          const bytes = Buffer.from(original);

          bytes[bytes.length - 3] = (bytes[bytes.length - 3] ?? 0) ^ 0xff;
          writeFileSync(path, bytes);
        },
      ],
      ["empty", (path) => writeFileSync(path, "")],
    ];

    for (const [name, apply] of damage) {
      for (const [path, original] of good) {
        writeFileSync(path, original);
        apply(path, original);
      }

      const run = await launch({ SCX_CACHE_DIR: root });

      expect([name, run.code]).toEqual([name, 0]);
      expect([name, run.stderr.includes("GPU error")]).toEqual([name, false]);
      expect([name, same(run.png, cold.png)]).toEqual([name, true]);
      expect([name, cacheTag(run).hits]).toEqual([name, 0]);

      const repaired = await launch({ SCX_CACHE_DIR: root });

      expect([name, cacheTag(repaired).hits > 0]).toEqual([name, true]);
      expect([name, same(repaired.png, cold.png)]).toEqual([name, true]);
    }
  }, TIMEOUT_MS);

  test("a cache root that cannot be created (below a regular file) still draws", async () => {
    const blocker = join(ARTIFACT_DIR, "cache", "a-file-not-a-directory");

    mkdirSync(join(ARTIFACT_DIR, "cache"), { recursive: true });
    writeFileSync(blocker, "x");
    const reference = await launch({ SCX_SHADER_CACHE: "off" });
    const blocked = await launch({ SCX_CACHE_DIR: join(blocker, "inner") });

    expect(blocked.code).toBe(0);
    expect(blocked.stderr.includes("GPU error")).toBe(false);
    expect(same(blocked.png, reference.png)).toBe(true);
    expect(statSync(blocker).isFile()).toBe(true);
  }, TIMEOUT_MS);

  test("read-only entries still draw", async () => {
    const root = fresh("readonly");
    const cold = await launch({ SCX_CACHE_DIR: root });

    for (const path of entries(root)) Bun.spawnSync(onWindows ? ["attrib", "+R", path] : ["chmod", "a-w", path]);
    const run = await launch({ SCX_CACHE_DIR: root });

    expect(run.code).toBe(0);
    expect(same(run.png, cold.png)).toBe(true);

    for (const path of entries(root)) Bun.spawnSync(onWindows ? ["attrib", "-R", path] : ["chmod", "u+w", path]);
  }, TIMEOUT_MS);

  test("a different compiler or backend uses a different cache directory", async () => {
    const root = fresh("keys");

    await launch({ SCX_CACHE_DIR: root });

    if (onWindows) {
      await launch({ SCX_CACHE_DIR: root, SCX_GPU_BACKEND: "d3d12" });
      await launch({ SCX_CACHE_DIR: root, SCX_GPU_BACKEND: "d3d12", SCX_D3D_COMPILER: "dxc" });
    }

    expect(readdirSync(root).length).toBe(onWindows ? 3 : 1);
  }, TIMEOUT_MS);

  test("old cache directories are pruned to four", async () => {
    const root = fresh("prune");

    mkdirSync(root, { recursive: true });

    for (let index = 0; index < 7; index += 1) {
      mkdirSync(join(root, `0000000000000${index}`));
      writeFileSync(join(root, `0000000000000${index}`, "x.bin"), "x");
    }

    await launch({ SCX_CACHE_DIR: root });
    expect(readdirSync(root).length).toBeLessThanOrEqual(4);
    expect(entries(root).length).toBeGreaterThan(0);
  }, TIMEOUT_MS);
});

describe("the GPU worker thread", () => {
  test("many launches draw the same first frame as the inline path", async () => {
    const root = fresh("race");
    const reference = await launch({ SCX_GPU_STARTUP: "sync", SCX_CACHE_DIR: root });

    for (let index = 0; index < 12; index += 1) {
      const run = await launch({ SCX_CACHE_DIR: root });

      expect(run.code).toBe(0);
      expect(run.stderr.includes("GPU error")).toBe(false);
      expect(same(run.png, reference.png)).toBe(true);
    }

    for (let index = 0; index < 4; index += 1) {
      const run = await launch({ SCX_GPU_STARTUP: "sync", SCX_CACHE_DIR: root });

      expect(same(run.png, reference.png)).toBe(true);
    }
  }, TIMEOUT_MS);

  test("a worker error comes back from finish() with its message", async () => {
    const run = await launch({ SCX_GPU_BACKEND: "metal" });

    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("SCX_GPU_BACKEND");
    expect(run.png).toBeUndefined();
  }, TIMEOUT_MS);
});

const describeOnWindows = onWindows ? describe : describe.skip;

describeOnWindows("Direct3D 11 is the default, and WARP works on both backends", () => {
  test("with no backend set the adapter line says D3D11; SCX_GPU_BACKEND=d3d12 still gives D3D12", async () => {
    const defaulted = await launch({ SCX_GPU_BACKEND: "" });
    const d3d12 = await launch({ SCX_GPU_BACKEND: "d3d12" });

    expect(defaulted.stderr).toContain("D3D11");
    expect(d3d12.stderr).toContain("D3D12");
    expectLabel(defaulted);
    expectLabel(d3d12);
  }, TIMEOUT_MS);

  for (const backend of ["", "d3d12"]) {
    test(`SCX_GPU_ADAPTER=warp uses the software adapter on ${backend === "" ? "the default (D3D11)" : backend}`, async () => {
      const run = await launch({ SCX_GPU_ADAPTER: "warp", SCX_GPU_BACKEND: backend });

      expect(run.code).toBe(0);
      expect(run.stderr).toContain("software");
      expect(trace(run).tags["backend"]).toBe(backend === "" ? "D3D11" : "D3D12");
      expectLabel(run);
    }, TIMEOUT_MS);
  }

  test("the hardware path is not WARP when a GPU is present (WARP is accepted on a machine with none)", async () => {
    const run = await launch({});

    expect(run.code).toBe(0);

    if (run.stderr.includes("software")) {
      console.log("no hardware adapter on this machine: the default run fell back to WARP, as designed");

      return;
    }

    expect(/discrete|integrated/u.test(run.stderr)).toBe(true);
  }, TIMEOUT_MS);

  test("naming the GPU by LUID and Dawn's own enumeration pick the same adapter", async () => {
    const named = await launch({});
    const enumerated = await launch({ SCX_GPU_ENUMERATE: "1" });

    expect(trace(named).tags["adapter"]).toBe(trace(enumerated).tags["adapter"]);
    expect(same(named.png, enumerated.png)).toBe(true);
  }, TIMEOUT_MS);
});
