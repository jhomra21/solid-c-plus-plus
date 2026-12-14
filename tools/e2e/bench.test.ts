/**
 * End-to-end test of `--bench` and of the 5,000-node scene (Phase 1 M5, D-57 P2): the window draws forced frames, and perf.json says
 * how long the engine's own work took. The criterion: `work` p95 under 2 ms on a release build, windowed, 2,000 frames after 300 of
 * warm-up, with no JS (this scene has none). Debug and sanitizer builds run 50 frames after 10 and check the report, not the time.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The scene is not 5,000 nodes (the number is the criterion) -> perf.json's "nodes" is at least 5000 and paint visited all of them.
 *  2. The bench measures fewer frames than asked, or counts the warm-up -> "measured" is what was asked and each stage's count is the same.
 *  3. A frame is skipped (damage found nothing, D-40) and so not measured -> the bench forces frames: the count says so.
 *  4. "work" includes the wait for the display -> work p95 is far below frame p50 (vsync) and equals frame minus acquire and present.
 *  5. The scene draws one call per box, label and dot (a rect/glyph switch per cell) -> the allocations and the time do not change with
 *     it, but paint's run batching does: work p95 stays under 2 ms.
 *  6. A frame allocates more as the run goes (a buffer that regrows, a leak) -> the last quarter's allocations per frame do not exceed the first's.
 *  7. perf.json is not written or is not JSON -> the file is read and parsed here.
 *  8. A bench flag is used wrongly -> usage errors (exit 2, one line): --bench-frames without --bench, --bench with --snap or --frames.
 *  9. Paint or the damage tracker allocates the scene's vectors again every frame (the frame is moved out of paint and into the tracker, the batched
 *     scene is a fresh local) -> the allocations per frame stay at or under what the scene cost before the frames were kept (47 on Windows release).
 * 10. The damage checking mode (it allocates and reads every instance) slows the timed run and fills the allocation count -> the measured run sets
 *     SCX_DAMAGE_CHECK=0, and a separate short run of the same scene has it on, so the 5,000-node scene is also checked for a missed mark.
 *
 * Artifact: artifacts/e2e/bench/bench-static-perf.json (the whole report, every stage with p50, p95, p99, max).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, runExecutable } from "./examples.ts";

const DIRECTORY = join("artifacts", "e2e", "bench");
const TIMEOUT_MS = 180_000;
const WORK_LIMIT_MS = 2;

// operator new calls per frame of this scene at 0bac3df, before PaintFrame, RetainedPaint and the batched scene were kept between frames.
const ALLOCS_BEFORE_KEPT_FRAMES = 47;
const RELEASE = (process.env["SCX_PRESET"] ?? "").endsWith("release");

// Debug and sanitizer builds draw a short run: 2,300 frames under ASan on a paravirtual Metal device take longer than any sane timeout, and
// only a release build has a time to check.
const WARMUP = RELEASE ? 300 : 10;

const MEASURED = RELEASE ? 2000 : 50;

type Summary = { readonly count: number; readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number; readonly mean: number };

type Perf = {
  readonly type: string;
  readonly nodes: number;
  readonly warmup: number;
  readonly measured: number;
  readonly ms: Readonly<Record<string, Summary>>;
  readonly paint: Readonly<Record<string, Summary>>;
  readonly allocsPerFrame: { readonly counter: string; readonly firstQuarter?: Summary; readonly lastQuarter?: Summary };
  readonly damage: { readonly lastFrame: readonly number[] };
};

async function bench(name: string, executable: string, extra: readonly string[], check = false): Promise<Perf> {
  mkdirSync(DIRECTORY, { recursive: true });
  const out = join(DIRECTORY, `${name}-perf.json`);
  // The checking mode allocates and reads every instance: it is off for the runs whose time and allocations are measured.
  const environment = { ...PRIMARY.environment, SCX_DAMAGE_CHECK: check ? "1" : "0" };
  const run = await runExecutable(executable, ["--bench", "--perf-out", out, ...extra], environment, 150_000);

  expect(run.code, run.stderr).toBe(0);

  // SAFETY: the runner writes this shape (engine/scx/README.md, "perf.json").
  return JSON.parse(readFileSync(out, "utf8")) as Perf;
}

function stage(perf: { readonly ms: Record<string, Summary> }, name: string): Summary {
  const found = perf.ms[name];

  if (found === undefined) throw new Error(`perf.json has no stage ${name}`);

  return found;
}

/** F: a steady-state frame allocates the same every time, and no more than before the frames were kept. */
function expectSteadyAllocations(perf: Perf): void {
  const { counter, firstQuarter, lastQuarter } = perf.allocsPerFrame;

  expect(counter).toContain("operator new");
  expect(lastQuarter?.p50 ?? Infinity).toBeLessThanOrEqual(firstQuarter?.p50 ?? 0);
  expect(lastQuarter?.p50 ?? Infinity).toBeLessThanOrEqual(ALLOCS_BEFORE_KEPT_FRAMES);
}

describe("--bench", () => {
  test(
    "the 5,000-node scene: forced frames after a warm-up (2,000 after 300 on a release build, 50 after 10 otherwise), work p95 under 2 ms on a release build",
    async () => {
      const perf = await bench("bench-static", "scx-bench-static", RELEASE ? [] : ["--bench-frames", String(MEASURED), "--warmup", String(WARMUP)]);
      const stages = Object.values(perf.ms);

      expect(perf.type).toBe("scx-bench");
      expect(perf.nodes).toBeGreaterThanOrEqual(5000);
      expect(perf.warmup).toBe(WARMUP);
      expect(perf.measured).toBe(MEASURED);
      expect(stages.every((stage) => stage.count === MEASURED)).toBe(true);
      expect(perf.paint["visited"]?.p50).toBeGreaterThanOrEqual(5000);

      const work = stage(perf, "work");
      const frame = stage(perf, "frame");
      const acquire = stage(perf, "acquire");
      const present = stage(perf, "present");

      // Work is the frame without the two waits for the display.
      expect(work.mean).toBeCloseTo(frame.mean - acquire.mean - present.mean, 3);
      expect(work.p50).toBeLessThan(frame.p50 + 1e-9);

      expectSteadyAllocations(perf);
      expect(perf.damage.lastFrame).toEqual([0, 0, 0, 0]);

      console.log(`bench-static ${RELEASE ? "release" : "non-release"}: ${perf.nodes} nodes, work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms`);

      if (RELEASE) expect(work.p95).toBeLessThan(WORK_LIMIT_MS);
    },
    TIMEOUT_MS,
  );

  test(
    "the 5,000-node scene with the damage checking mode on: 50 forced frames after 10 are checked for a missed mark, in every build",
    async () => {
      const perf = await bench("bench-static-check", "scx-bench-static", ["--bench-frames", "50", "--warmup", "10"], true);

      expect(perf.measured).toBe(50);
      expect(perf.damage.lastFrame).toEqual([0, 0, 0, 0]);
    },
    TIMEOUT_MS,
  );

  test(
    "hello draws the frames it is asked for and reports them",
    async () => {
      const perf = await bench("hello", "scx-hello", ["--bench-frames", "60", "--warmup", "10"]);

      expect(perf.measured).toBe(60);
      expect(perf.warmup).toBe(10);
      expect(perf.allocsPerFrame.counter).toBe("none");
    },
    TIMEOUT_MS,
  );

  test("bench flags used wrongly are usage errors", async () => {
    for (const flags of [["--bench-frames", "5"], ["--bench", "--snap", join(DIRECTORY, "x.png")], ["--bench", "--frames", "5"], ["--bench", "--bench-frames", "0"], ["--op-words", "63", "--tree", join(DIRECTORY, "x.json")], ["--op-words", "many", "--tree", join(DIRECTORY, "x.json")], ["--bench", "--perf-out", DIRECTORY]]) {
      const run = await runExecutable("scx-hello", flags, PRIMARY.environment);

      expect(run.code, flags.join(" ")).toBe(2);
      expect(run.stderr.trim().split("\n").filter((line) => line.startsWith("scx-hello:")).length).toBe(1);
    }
  }, TIMEOUT_MS);
});
