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
 *
 * Added with the text cache and per-node culling (D-46; failure list items 15 to 24 in README.md):
 * 13. Culling drops a node whose translated subtree, children or live-slot translate is on the window (4 to 6) -> --no-cull and the
 *     default draw byte-identical pictures at frames 0, 30 and, with --speed 3000 (the scrolls wrap), 7 and 40, both variants, 1x and
 *     2x. The farthest scroll it reached is in perf.json, so the frames are shown to have scrolled.
 * 14. Cull and cache counters are wrong or the cache is not used -> in a measured run the culled nodes are most of the drawn ones
 *     with culling on and none with --no-cull, drawing fewer glyphs, and a steady scene shapes 0 lines per frame (0 cache misses).
 * 15. The cache grows without a bound after a scroll over all 10,000 rows (8) -> with a 256 KiB budget the cache never passes it,
 *     evicts, and draws the same picture as the default budget.
 * 16. A scale change keeps text made for the old size (2) -> --rescale-after draws at 1x, then 2x in one process; the picture equals a
 *     fresh process at 2x. The same with an atlas of 192 pixels, which holds the text at 1x but not at 2x, so it empties on the way.
 *     (A frame that fills the atlas and is made again is tested on small scenes in text-cache.test.ts.)
 * 17. The mapped per-frame upload (D-53, Metal) races the GPU, starves, or draws a stale slot -> the headless pictures at frames 0, 30 and
 *     400 equal those drawn with SCX_MAPPED_UPLOAD=off (wgpuQueueWriteBuffer), both variants; a windowed run of 400 frames ends with
 *     0 errors, all its frames measured and 0 repeated playheads (every slot cycled many times). Off Metal both sides take one path.
 * 18. A lost device hangs the frame loop (every map aborts, 8 dead slots, then 20 s per frame) -> SCX_TEST_LOSE_DEVICE=5 makes the renderer
 *     call wgpuDeviceForceLoss; the run exits 1 within 10 s naming the loss, with no slot wait (macOS).
 * 19. The fallback to wgpuQueueWriteBuffer is silent -> perf.json says uploadPath: "mapped" by default on macOS and "write-buffer" with
 *     SCX_MAPPED_UPLOAD=off (bench:mem-limit fails unless it is "mapped").
 * 20. Every slot stays busy -> SCX_TEST_HOLD_SLOTS=1 never maps a slot again; after 50 ms each frame goes through wgpuQueueWriteBuffer, the
 *     picture equals the unheld one, and perf.json counts the fallbacks (uploadBusyFallbacks) instead of failing or waiting 20 s.
 * 21. A burst keeps the whole ring -> the slot count in perf.json stays within 1 to 8 over a 460-frame run.
 *
 * Added with the per-frame allocation count (D-58 F):
 * 22. A frame allocates more and more as it runs (a buffer that is made again, a container that is never cleared, a leak) -> the
 *     operator new calls per frame (alloc_counter.cc, in perf.json as allocsPerFrame) of the last quarter of the measured frames are no
 *     more than those of the first quarter, in both variants, after 100 warm-up frames.
 * 23. The counter counts nothing (the replaced operator new is not the one linked) -> a measured frame has at least one allocation.
 *
 * Added with incremental damage:
 * 24. The damage checking mode (SCX_DAMAGE_CHECK=1, which runExecutable sets for every other suite) slows the timed frames -> every run here
 *     sets SCX_DAMAGE_CHECK=0.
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
  readonly uploadPath: string;
  readonly uploadSlots: number;
  readonly uploadBusyFallbacks: number;
  readonly mode: string;
  readonly clock: string;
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
  return runExecutable(EXECUTABLE, ["--bundle", BUNDLE, ...args], { SCX_DAMAGE_CHECK: "0", ...environment }, TIMEOUT_MS - 10_000);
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

type Counts = { readonly count: number; readonly p50: number; readonly max: number };

type AllocPerf = Perf & {
  readonly allocsPerFrame: { readonly counter: string; readonly all: AllocSummary; readonly firstQuarter: AllocSummary; readonly lastQuarter: AllocSummary };
};

type AllocSummary = Counts & { readonly mean: number };

type CullPerf = Perf & {
  readonly workDefinition: string;
  readonly paint: { readonly cull: boolean; readonly visited: Counts; readonly culled: Counts; readonly emitted: Counts; readonly skipped: Counts; readonly skippedNodes: Counts; readonly glyphs: Counts };
  readonly text: {
    readonly budgetBytes: number;
    readonly measured: { readonly hits: number; readonly misses: number; readonly evictions: number; readonly atlasResets: number; readonly bytesMax: number };
    readonly total: { readonly misses: number; readonly evictions: number; readonly atlasResets: number; readonly bytes: number; readonly entries: number };
  };
};

/** A headless snapshot with extra flags, written to artifacts/e2e/stress-daw/<name>.png. */
async function snapshotWith(variant: string, name: string, frame: number, extra: readonly string[], environment: Readonly<Record<string, string>> = {}): Promise<string> {
  const png = join(ARTIFACT_DIR, `${name}.png`);
  const result = await run(["--headless", "--meters", variant, "--at-frame", String(frame), "--snap", png, ...extra], environment);

  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("atlas is full");

  return png;
}

async function benchWith(name: string, extra: readonly string[]): Promise<CullPerf> {
  const out = join(ARTIFACT_DIR, `${name}-perf.json`);
  // SAFETY: perfOf returns the perf.json this program wrote, whose fields are the ones CullPerf lists (report.cc, perf_json).
  const perf = perfOf(await run(["--headless", "--meters", "live", "--bench", "--no-batch-bench", "--perf-out", out, ...extra]), out) as CullPerf;

  expect(perf.errors).toBe(0);

  return perf;
}

function samePicture(a: string, b: string, label: string): void {
  expect(comparePixels(loadPng(a), loadPng(b)).bytes, label).toBe(0);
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

/**
 * The stall froze the scene for at least the JS busy loop, and the scene moved again after it. The
 * loop times itself with Date.now(), a wall clock the OS may slew, while the host measures with
 * steady_clock; on a macOS CI runner a 1,001 ms wall-clock loop measured 999.9 ms. So the JS time
 * gets a 2 ms allowance; the freeze must still cover the full 1,000 ms.
 */
function expectStall(stall: NonNullable<Perf["stall"]>): void {
  expect(stall.clock).toBe("steady_clock");
  expect(stall.requestedMs).toBe(1000);
  expect(stall.jsInStalledFrameMs).toBeGreaterThanOrEqual(998);
  expect(stall.freezeMs).toBeGreaterThanOrEqual(1000);
  expect(stall.freezeMs).toBeGreaterThan(stall.jsInStalledFrameMs);
  expect(stall.resumed).toBe(true);
}

describe("stress-daw", () => {
  ensureDirectory(ARTIFACT_DIR);

  test("the bundle builds", async () => {
    expect(await bundleApp(join("examples", "stress-daw", "app", "main.tsx"), BUNDLE)).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("--bench-clock: warm by default and quiet on request, reported in perf.json; wrong uses are usage errors", async () => {
    const warmOut = join(ARTIFACT_DIR, "clock-warm-perf.json");
    const quietOut = join(ARTIFACT_DIR, "clock-quiet-perf.json");
    const fast = ["--headless", "--meters", "live", "--bench", "--bench-frames", "6", "--warmup", "2", "--no-batch-bench"];
    const warm = await run([...fast, "--perf-out", warmOut]);
    const quiet = await run([...fast, "--bench-clock", "quiet", "--perf-out", quietOut]);

    expect(perfOf(warm, warmOut).clock).toBe("warm");
    expect(warm.stderr).toContain("bench clock: warm");
    expect(perfOf(quiet, quietOut).clock).toBe("quiet");
    expect(quiet.stderr).toContain("bench clock: quiet");

    for (const flags of [["--bench-clock", "warm"], ["--bench", "--bench-clock", "hot"], ["--bench", "--bench-clock"], ["--bench-clock", "quiet", "--headless", "--snap", join(ARTIFACT_DIR, "x.png")]]) {
      const bad = await run(flags);

      expect(bad.code, flags.join(" ")).toBe(2);
      expect(bad.stderr).not.toContain("bench clock:");
    }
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

describe("culling and the text cache on the stress scene (D-46)", () => {
  const SCENES = [
    { name: "slow", speed: "1", frames: [0, 30] },
    { name: "wrapping", speed: "3000", frames: [7, 40] },
  ] as const;

  describe.each(VARIANTS)("the %s variant", (variant) => {
    describe.each([1, 2])("at %ix", (scale) => {
      test.each(SCENES.flatMap((scene) => scene.frames.map((frame) => [scene.name, scene.speed, frame] as const)))(
        "culling changes no pixel: %s, speed %s, frame %i",
        async (name, speed, frame) => {
          const shared = ["--speed", speed, "--scale", String(scale)];
          const stem = `cull-${variant}-${scale}x-${name}-${frame}`;

          const [on, off] = await Promise.all([
            snapshotWith(variant, `${stem}-on`, frame, shared),
            snapshotWith(variant, `${stem}-off`, frame, [...shared, "--no-cull"]),
          ]);

          samePicture(on, off, stem);
        },
        TIMEOUT_MS,
      );
    });
  });

  test("the culled frames scrolled: the wrapping run reaches far into the list, the slow one does not", async () => {
    const wrapping = await benchWith("wrapping", ["--speed", "3000", "--bench-frames", "40", "--warmup", "4"]);
    const slow = await benchWith("slow", ["--bench-frames", "40", "--warmup", "4"]);

    expect(wrapping.observed.scrollY).toBeGreaterThan(wrapping.extents.scrollY * 0.5);
    expect(slow.observed.scrollY).toBeLessThan(slow.extents.scrollY * 0.01);
  }, TIMEOUT_MS);

  test("most nodes are culled, with --no-cull none, and a steady scene shapes no line", async () => {
    const culled = await benchWith("culled", ["--bench-frames", "20", "--warmup", "4"]);
    // Drawing all 10,000 labels needs about 7 MB of lines, more than the default budget, so this run has room for them.
    const everything = await benchWith("not-culled", ["--bench-frames", "20", "--warmup", "4", "--no-cull", "--text-cache-bytes", "67108864"]);

    expect(culled.paint.cull).toBe(true);
    expect(everything.paint.cull).toBe(false);
    expect(culled.paint.culled.p50).toBeGreaterThan(culled.paint.emitted.p50 * 10);
    expect(everything.paint.culled.max).toBe(0);
    expect(everything.paint.emitted.p50).toBeGreaterThan(culled.paint.emitted.p50 * 10);
    expect(everything.paint.glyphs.p50).toBeGreaterThan(culled.paint.glyphs.p50 * 10);
    // A skipped subtree is not walked: the nodes walked and the nodes inside skipped subtrees are every node, with culling or without.
    expect(everything.paint.skipped.max).toBe(0);
    expect(culled.paint.skipped.p50).toBeGreaterThan(0);
    expect(culled.paint.visited.p50 + culled.paint.skippedNodes.p50).toBe(everything.paint.visited.p50);
    expect(culled.paint.visited.p50).toBeLessThan(everything.paint.visited.p50 / 10);
    expect(culled.paint.culled.p50 + culled.paint.emitted.p50).toBe(everything.paint.emitted.p50);
    expect(culled.text.measured.misses).toBe(0);
    expect(everything.text.measured.misses).toBe(0);
    expect(culled.text.measured.hits).toBeGreaterThan(0);
    expect(culled.text.measured.atlasResets).toBe(0);
    expect(culled.workDefinition).toContain("excluded");
  }, TIMEOUT_MS);

  test("the cache stays under its budget through a scroll over all 10,000 rows, evicts, and draws the same", async () => {
    const budget = 262_144;
    const perf = await benchWith("budget", ["--speed", "80", "--bench-frames", "300", "--warmup", "2", "--text-cache-bytes", String(budget)]);

    expect(perf.observed.scrollY).toBeGreaterThan(perf.extents.scrollY * 0.99);
    expect(perf.text.budgetBytes).toBe(budget);
    expect(perf.text.measured.bytesMax).toBeLessThanOrEqual(budget);
    expect(perf.text.total.bytes).toBeLessThanOrEqual(budget);
    expect(perf.text.total.evictions).toBeGreaterThan(1000);
    expect(perf.text.measured.misses).toBeGreaterThan(0);
    expect(perf.text.measured.atlasResets).toBe(0);

    const small = await snapshotWith("live", "budget-small", 40, ["--speed", "80", "--text-cache-bytes", String(budget)]);
    const roomy = await snapshotWith("live", "budget-roomy", 40, ["--speed", "80"]);

    samePicture(small, roomy, "a small cache draws the same");
  }, TIMEOUT_MS);

  describe.each(VARIANTS)("a change of scale, the %s variant", (variant) => {
    test("draws at the new scale what a fresh process draws", async () => {
      const changed = await snapshotWith(variant, `rescale-${variant}`, 6, ["--rescale-after", "3", "--rescale-to", "2"]);
      const fresh = await snapshotWith(variant, `rescale-${variant}-fresh`, 6, ["--scale", "2"]);

      samePicture(changed, fresh, "rescaled to 2x");
    }, TIMEOUT_MS);
  });

  test("a change of scale with a glyph atlas that fills on the way still matches, and the reset is reported", async () => {
    const side = "192";
    const changed = await snapshotWith("live", "rescale-small-atlas", 6, ["--atlas-side", side, "--rescale-after", "3", "--rescale-to", "2"]);
    const fresh = await snapshotWith("live", "rescale-small-atlas-fresh", 6, ["--atlas-side", side, "--scale", "2"]);
    const perf = await benchWith("rescale-small-atlas", ["--atlas-side", side, "--bench-frames", "6", "--warmup", "2", "--rescale-after", "4", "--rescale-to", "2"]);

    samePicture(changed, fresh, "rescaled to 2x with a small atlas");
    expect(perf.text.total.atlasResets).toBeGreaterThanOrEqual(1);
  }, TIMEOUT_MS);

  test("perf.json says what work is, and work is the frame without acquire and present", async () => {
    const perf = await benchWith("work", ["--bench-frames", "10", "--warmup", "2"]);

    expect(perf.workDefinition).toContain("frame minus acquire and present");
    expect(perf.workDefinition).toContain("vsync");
    expect(perf.ms["work"]?.p50 ?? Infinity).toBeLessThanOrEqual(perf.ms["frame"]?.p50 ?? 0);
  }, TIMEOUT_MS);
});

describe("allocations per frame (D-58 F)", () => {
  const FRAMES = 400;
  // Allocations of the warm-up fill the caches (text, glyph atlas, the buffers that grow to their size), so they are not measured.
  const WARMUP = 100;

  describe.each(VARIANTS)("the %s variant", (variant) => {
    test("a frame at the end of the run allocates no more than one at the start", async () => {
      const out = join(ARTIFACT_DIR, `allocs-${variant}-perf.json`);
      const result = await run(["--headless", "--meters", variant, "--bench", "--bench-frames", String(FRAMES), "--warmup", String(WARMUP), "--no-batch-bench", "--perf-out", out]);
      // SAFETY: perfOf returns the perf.json this program wrote, whose allocsPerFrame is the object AllocPerf lists (report.cc, allocs_json).
      const { allocsPerFrame: allocs } = perfOf(result, out) as AllocPerf;

      expect(allocs.all.count).toBe(FRAMES);
      expect(allocs.firstQuarter.count).toBe(FRAMES / 4);
      expect(allocs.lastQuarter.count).toBe(FRAMES / 4);
      expect(allocs.all.p50, "the counter counts nothing").toBeGreaterThan(0);
      // Equal in practice (the live variant makes 97 every frame); the margin only keeps a stray cache miss from failing a run.
      expect(allocs.lastQuarter.p50).toBeLessThanOrEqual(allocs.firstQuarter.p50 * 1.05 + 1);
      expect(allocs.lastQuarter.mean).toBeLessThanOrEqual(allocs.firstQuarter.mean * 1.05 + 1);
    }, TIMEOUT_MS);
  });
});

describe("per-frame upload path (D-53)", () => {
  for (const variant of VARIANTS) {
    test(`${variant}: the mapped upload and wgpuQueueWriteBuffer draw the same pictures`, async () => {
      for (const frame of [0, 30, 400]) {
        const mapped = await snapshotWith(variant, `upload-mapped-${variant}-${frame}`, frame, []);
        const queued = await snapshotWith(variant, `upload-queued-${variant}-${frame}`, frame, [], { SCX_MAPPED_UPLOAD: "off" });

        samePicture(mapped, queued, `${variant} frame ${frame}`);
      }
    }, TIMEOUT_MS);
  }

  test("a windowed run cycles every slot many times with no error and no repeated frame", async () => {
    const out = join(ARTIFACT_DIR, "upload-windowed-perf.json");
    const result = await run(["--meters", "live", "--bench", "--bench-frames", "400", "--warmup", "60", "--no-batch-bench", "--perf-out", out]);
    const perf = perfOf(result, out);

    expect(perf.errors).toBe(0);
    expect(perf.measuredFrames).toBe(400);
    expect(perf.repeatedPlayheadFrames).toBe(0);
    expect(result.stderr).not.toContain("frame slot");
  }, TIMEOUT_MS);

  test("the upload path is named: mapped on macOS by default, write-buffer when SCX_MAPPED_UPLOAD=off (failure 15)", async () => {
    const fast = ["--bench-frames", "10", "--warmup", "2"];
    const normal = await benchWith("upload-path-default", fast);

    expect(normal.uploadPath).toBe(process.platform === "darwin" ? "mapped" : "write-buffer");

    if (process.platform !== "darwin") expect(normal.uploadSlots).toBe(0);

    const out = join(ARTIFACT_DIR, "upload-path-off-perf.json");
    const off = perfOf(await run(["--headless", "--meters", "live", "--bench", "--no-batch-bench", "--perf-out", out, ...fast], { SCX_MAPPED_UPLOAD: "off" }), out);

    expect(off.uploadPath).toBe("write-buffer");
    expect(off.uploadSlots).toBe(0);
  }, TIMEOUT_MS);

  // Both hooks drive the mapped path, which only macOS has.
  const mappedOnly = process.platform === "darwin" ? test : test.skip;
  const HEADLESS_BENCH = ["--headless", "--meters", "live", "--bench", "--bench-frames", "40", "--warmup", "5", "--no-batch-bench", "--perf-out", join(ARTIFACT_DIR, "upload-hook-perf.json")];

  mappedOnly("a lost device fails the frame at once and does not wait for slots (failure 12)", async () => {
    const started = performance.now();
    const result = await run(HEADLESS_BENCH, { SCX_TEST_LOSE_DEVICE: "5" });
    const seconds = (performance.now() - started) / 1000;

    expect(result.code, result.stdout).toBe(1);
    expect(result.stderr).toContain("the GPU device was lost");
    expect(result.stderr).not.toContain("frame slot");
    // Before the fix every frame past the eighth slept 20 s in pump_events.
    expect(seconds).toBeLessThan(10);
  }, TIMEOUT_MS);

  mappedOnly("a ring that never gets a slot back falls back for the frame, draws the same picture, and does not wait 20 s (failure 16)", async () => {
    const hold = { SCX_TEST_HOLD_SLOTS: "1" };
    const started = performance.now();
    const held = await snapshotWith("live", "upload-held", 30, [], hold);
    const seconds = (performance.now() - started) / 1000;

    samePicture(held, await snapshotWith("live", "upload-free", 30, []), "frame 30 with every slot held");
    // Before the fix a held ring waited 20 s in pump_events, then failed the frame.
    expect(seconds).toBeLessThan(10);

    const out = join(ARTIFACT_DIR, "upload-held-perf.json");
    const perf = perfOf(await run(HEADLESS_BENCH.slice(0, -1).concat(out), hold), out);

    expect(perf.uploadPath).toBe("mapped");
    expect(perf.uploadSlots).toBe(8);
    expect(perf.uploadBusyFallbacks).toBeGreaterThan(0);
    expect(perf.errors).toBe(0);
  }, TIMEOUT_MS);

  mappedOnly("a long run never holds more than 8 slots (failure 17)", async () => {
    const perf = await benchWith("upload-slots", ["--bench-frames", "400", "--warmup", "60"]);

    expect(perf.uploadSlots).toBeGreaterThanOrEqual(1);
    expect(perf.uploadSlots).toBeLessThanOrEqual(8);
  }, TIMEOUT_MS);
});
