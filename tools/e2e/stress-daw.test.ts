/**
 * End-to-end test of examples/stress-daw: 30 tracks with stereo meters, a horizontally scrolling arrangement of 2,000 clips with a
 * playhead, a vertically scrolling list of 10,000 rows, in two variants (meters set by Solid signals, meters bound to live slots that
 * C++ writes), measured by `--bench`, with a stall test.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each (examples/stress-daw/README.md has the same list
 * with the measurement side):
 *
 *  1. The scene is not the scene (a missing meter, clip or row) -> the --tree dump of each variant has 30 meters (60 bars), 2,000 clips
 *     and 10,000 rows, and the bundle builds.
 *  2. Frames the on-demand loop skipped (D-40) are never measured, so the percentiles look good -> a windowed --bench run finishes with
 *     exactly N measured frames, and in each the playhead is not where it was in the one before (0 repeated frames). A skipped frame
 *     would repeat the playhead or the run would hang until the timeout.
 *  3. Vsync (Fifo, D-31) caps the frame time and hides the cost -> perf.json says which present mode ran and splits acquire and present
 *     from the rest; "work" (frame without acquire and present) is never above "frame". Whether the display rate caps a windowed run
 *     cannot be asserted: it depends on the monitor. SCX_PRESENT_MODE=immediate runs are reported by name so a number is never mixed.
 *  4. Warm-up frames get into the percentiles -> perf.json has the warm-up count and the measured count apart, and the percentiles are
 *     over exactly the measured count.
 *  5. Live-slot writes race paint, or paint reads a torn value -> NOT checkable here by a test: D-23 runs writes and paint on one thread,
 *     and the slots are relaxed atomics for a later render thread. The check that the frame drew what was written is item 6.
 *  6. A meter value is never repainted (a stale frame) -> the first frame and frame 30 differ inside the meter column and inside the
 *     playhead strip, in both variants, and the signal and live-slot variants draw the same pixels at frame 0 and frame 30.
 *  7. A scroll goes beyond its content -> the farthest the playhead and both scrolls went stays inside the extents read from the laid out
 *     tree, and the lowest value they took is never below 0.
 *  8. The live-slot variant calls JS on an idle frame -> its measured frames count zero entries into the JS engine and zero JS time;
 *     the signal variant counts more than zero, so the counter is shown to work.
 *  9. The stall is measured from the wrong clock -> the gap comes from steady_clock stamps taken in C++ around the frame, and perf.json
 *     names the clock. The gap must be at least the 1,000 ms the JS loop ran and more than the JS time inside the stalled frame
 *     alone, and the meters resume after it.
 * 10. Windows timer resolution (a sleep or wait rounded to 15.6 ms) makes the frame times quantized -> NOT asserted: no part of the
 *     measurement sleeps. Frames are timed with steady_clock (QueryPerformanceCounter on Windows), and the stall is a busy loop. A
 *     windowed run's wake-ups come from vsync, not a timer.
 * 11. The snapshot is not deterministic -> the first frame of each variant, run twice, is byte-identical.
 * 12. A binary measured is a debug build -> perf numbers in README.md come from win-release; this test runs the default preset and
 *     asserts no number.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { comparePixels, ensureDirectory, find, flatten, loadPng, readDump, runExecutable } from "./examples.ts";
import { pixelAt } from "./png.ts";

import type { Dump, Run } from "./examples.ts";

const TIMEOUT_MS = 180_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "stress-daw");
const BUNDLE = join(ARTIFACT_DIR, "stress-daw.js");
const EXECUTABLE = "scx-stress-daw";
const VARIANTS = ["signals", "live"] as const;

type Summary = { readonly count: number; readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number };

type Perf = {
  readonly type: string;
  readonly variant: string;
  readonly mode: string;
  readonly presentMode: string;
  readonly nodes: number;
  readonly warmupFrames: number;
  readonly measuredFrames: number;
  readonly repeatedPlayheadFrames: number;
  readonly errors: number;
  readonly observed: { readonly playhead: number; readonly scrollX: number; readonly scrollY: number; readonly lowest: number };
  readonly extents: { readonly playhead: number; readonly scrollX: number; readonly scrollY: number };
  readonly jsEntries: { readonly total: number; readonly perFrameMin: number; readonly perFrameMax: number };
  readonly ms: Readonly<Record<string, Summary>>;
  readonly batch: { readonly ops: number; readonly runs: number; readonly applied: boolean; readonly medianMs: number; readonly p95Ms: number } | null;
  readonly stall: {
    readonly requestedMs: number;
    readonly freezeMs: number;
    readonly stalledFrameMs: number;
    readonly jsInStalledFrameMs: number;
    readonly resumed: boolean;
    readonly clock: string;
  } | null;
};

const STAGES = ["frame", "work", "tick", "js", "apply", "layout", "paint", "render", "acquire", "record", "submit", "present"];

function run(args: readonly string[], environment: Readonly<Record<string, string>> = {}): Promise<Run> {
  return runExecutable(EXECUTABLE, ["--bundle", BUNDLE, ...args], environment, TIMEOUT_MS - 10_000);
}

function perfOf(result: Run, path: string): Perf {
  expect(result.code, result.stderr).toBe(0);
  const line = result.stdout.split(/\r?\n/u).find((entry) => entry.startsWith('{"type":"stress-daw-perf"'));

  expect(line, `no perf line in: ${result.stdout}${result.stderr}`).toBeDefined();
  // SAFETY: scx-stress-daw prints perf.json as one JSON line (examples/stress-daw/report.cc, perf_json).
  const perf = JSON.parse(line ?? "{}") as Perf;

  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(perf);

  return perf;
}

function countKeys(root: Dump, pattern: RegExp): number {
  return flatten(root).filter((node) => pattern.test(node.key ?? "")).length;
}

async function snapshot(variant: string, name: string, frame = 0): Promise<{ readonly png: string; readonly tree: string }> {
  const png = join(ARTIFACT_DIR, `${variant}-${name}.png`);
  const tree = join(ARTIFACT_DIR, `${variant}-${name}.json`);
  const result = await run(["--headless", "--meters", variant, "--at-frame", String(frame), "--snap", png, "--tree", tree]);

  expect(result.code, result.stderr).toBe(0);

  return { png, tree };
}

/** The pixels inside a box (logical points, 1x) that are not the color of its first pixel. */
function changedInside(a: string, b: string, box: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }): number {
  const first = loadPng(a);
  const second = loadPng(b);
  let changed = 0;

  for (let y = box.top; y < box.bottom; y += 1) {
    for (let x = box.left; x < box.right; x += 1) {
      const p = pixelAt(first, x, y);
      const q = pixelAt(second, x, y);

      if (p.some((value, index) => value !== q[index])) changed += 1;
    }
  }

  return changed;
}

/** The playhead and both scrolls stayed inside their content, and none went below zero. */
function expectInsideContent(perf: Perf): void {
  expect(perf.observed.lowest).toBeGreaterThanOrEqual(0);
  expect(perf.observed.playhead).toBeLessThanOrEqual(perf.extents.playhead);
  expect(perf.observed.scrollX).toBeLessThanOrEqual(perf.extents.scrollX);
  expect(perf.observed.scrollY).toBeLessThanOrEqual(perf.extents.scrollY);
}

/** Every stage was measured once per measured frame, and the frame without its waits is not longer than the frame. */
function expectStages(perf: Perf, frames: number): void {
  for (const stage of STAGES) expect(perf.ms[stage]?.count, stage).toBe(frames);

  expect(perf.ms["work"]?.p50 ?? Infinity).toBeLessThanOrEqual(perf.ms["frame"]?.p50 ?? 0);
}

/** The 10,000-op batch ran 50 times and every run applied. */
function expectBatch(batch: Perf["batch"]): void {
  expect(batch?.ops).toBe(10_000);
  expect(batch?.runs).toBe(50);
  expect(batch?.applied).toBe(true);
  expect(batch?.medianMs ?? 0).toBeGreaterThan(0);
}

function stallOf(perf: Perf): NonNullable<Perf["stall"]> {
  if (perf.stall === null) throw new Error("perf.json has no stall");

  return perf.stall;
}

/** The stall froze the scene for at least the JS busy loop, and the scene moved again after it. */
function expectStall(stall: NonNullable<Perf["stall"]>): void {
  expect(stall.clock).toBe("steady_clock");
  expect(stall.requestedMs).toBe(1000);
  expect(stall.jsInStalledFrameMs).toBeGreaterThanOrEqual(1000);
  expect(stall.freezeMs).toBeGreaterThanOrEqual(1000);
  expect(stall.freezeMs).toBeGreaterThan(stall.jsInStalledFrameMs);
  expect(stall.resumed).toBe(true);
}

describe("stress-daw", () => {
  ensureDirectory(ARTIFACT_DIR);

  test("the bundle builds", async () => {
    expect(await bundleApp(join("examples", "stress-daw", "app", "main.tsx"), BUNDLE)).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  describe.each(VARIANTS)("the %s variant", (variant) => {
    test("the tree has 30 meters, 2,000 clips and 10,000 rows", async () => {
      const { tree } = await snapshot(variant, "first");
      const root = readDump(tree);

      expect(countKeys(root, /^meter-\d+$/u)).toBe(30);
      expect(countKeys(root, /^meter-\d+-[lr]$/u)).toBe(60);
      expect(countKeys(root, /^clip-\d+$/u)).toBe(2000);
      expect(countKeys(root, /^row-\d+$/u)).toBe(10_000);
      expect(find(root, "playhead")).toBeDefined();
    }, TIMEOUT_MS);

    test("the first frame is byte-identical across runs", async () => {
      const first = await snapshot(variant, "first");
      const again = await snapshot(variant, "again");

      expect(comparePixels(loadPng(first.png), loadPng(again.png)).bytes).toBe(0);
    }, TIMEOUT_MS);

    test("the meters and the playhead are repainted", async () => {
      const first = await snapshot(variant, "first");
      const later = await snapshot(variant, "later", 30);

      expect(changedInside(first.png, later.png, { left: 120, top: 40, right: 160, bottom: 860 })).toBeGreaterThan(100);
      expect(changedInside(first.png, later.png, { left: 220, top: 40, right: 1140, bottom: 860 })).toBeGreaterThan(100);
    }, TIMEOUT_MS);

    test("--bench has the measured frames and the stall, split by stage", async () => {
      const out = join(ARTIFACT_DIR, `${variant}-headless-perf.json`);
      const perf = perfOf(await run(["--headless", "--meters", variant, "--bench", "--bench-frames", "12", "--warmup", "4", "--stall-test", "--perf-out", out]), out);

      expect(perf.mode).toBe("headless-offscreen");
      expect(perf.variant).toBe(variant);
      expect(perf.errors).toBe(0);
      expect(perf.nodes).toBeGreaterThan(30_000);
      expect(perf.warmupFrames).toBe(4);
      expect(perf.measuredFrames).toBe(12);

      expectStages(perf, 12);
      expectBatch(perf.batch);
      expect(perf.observed.playhead).toBeGreaterThan(0);
      expectInsideContent(perf);
    }, TIMEOUT_MS);

    test("the stall freezes the meters for at least the 1,000 ms JS ran", async () => {
      const out = join(ARTIFACT_DIR, `${variant}-stall-perf.json`);
      const perf = perfOf(await run(["--headless", "--meters", variant, "--bench", "--bench-frames", "4", "--warmup", "2", "--stall-test", "--no-batch-bench", "--perf-out", out]), out);

      expectStall(stallOf(perf));
    }, TIMEOUT_MS);
  });

  test("a fast run wraps every scroll and stays inside the content", async () => {
    const out = join(ARTIFACT_DIR, "fast-perf.json");
    const perf = perfOf(await run(["--headless", "--meters", "live", "--speed", "3000", "--bench", "--bench-frames", "20", "--warmup", "4", "--no-batch-bench", "--perf-out", out]), out);

    expectInsideContent(perf);
    expect(perf.observed.playhead).toBeGreaterThan(perf.extents.playhead * 0.5);
    expect(perf.observed.scrollX).toBeGreaterThan(perf.extents.scrollX * 0.3);
  }, TIMEOUT_MS);

  test("the live-slot variant makes zero JS calls on an idle frame, and the signal variant does not", async () => {
    const live = join(ARTIFACT_DIR, "live-idle-perf.json");
    const signals = join(ARTIFACT_DIR, "signals-idle-perf.json");
    const idle = perfOf(await run(["--headless", "--meters", "live", "--bench", "--bench-frames", "20", "--warmup", "4", "--no-batch-bench", "--perf-out", live]), live);
    const busy = perfOf(await run(["--headless", "--meters", "signals", "--bench", "--bench-frames", "20", "--warmup", "4", "--no-batch-bench", "--perf-out", signals]), signals);

    expect(idle.jsEntries).toEqual({ total: 0, perFrameMin: 0, perFrameMax: 0 });
    expect(idle.ms["js"]?.max).toBe(0);
    expect(idle.ms["apply"]?.max).toBe(0);
    expect(busy.jsEntries.perFrameMin).toBeGreaterThan(0);
    expect(busy.ms["js"]?.p50 ?? 0).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("the two variants draw the same pixels", async () => {
    for (const frame of [0, 30]) {
      const signals = await snapshot("signals", `same-${frame}`, frame);
      const live = await snapshot("live", `same-${frame}`, frame);

      expect(comparePixels(loadPng(signals.png), loadPng(live.png)).bytes, `frame ${frame}`).toBe(0);
    }
  }, TIMEOUT_MS);

  describe.each(VARIANTS)("windowed, the %s variant", (variant) => {
    test("every frame is drawn and measured, with no repeated playhead", async () => {
      const out = join(ARTIFACT_DIR, `${variant}-windowed-perf.json`);
      const perf = perfOf(await run(["--meters", variant, "--bench", "--bench-frames", "30", "--warmup", "5", "--no-batch-bench", "--perf-out", out]), out);

      expect(perf.mode).toBe("windowed");
      expect(perf.presentMode).toBe("fifo");
      expect(perf.measuredFrames).toBe(30);
      expect(perf.ms["frame"]?.count).toBe(30);
      expect(perf.repeatedPlayheadFrames).toBe(0);
      expect(perf.errors).toBe(0);
    }, TIMEOUT_MS);
  });

  test("a run that names another present mode says so", async () => {
    const out = join(ARTIFACT_DIR, "immediate-perf.json");
    const perf = perfOf(await run(["--meters", "live", "--bench", "--bench-frames", "10", "--warmup", "3", "--no-batch-bench", "--perf-out", out], { SCX_PRESENT_MODE: "immediate" }), out);

    expect(perf.presentMode).toBe("immediate");
  }, TIMEOUT_MS);
});
