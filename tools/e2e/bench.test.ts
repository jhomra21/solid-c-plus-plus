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
 * Added with the incremental damage and the batch reuse (plans/phase-1-m5-incremental-damage.md, sections 5 and 6). After them a forced frame
 * of the static scene compares nothing and reuses its batch, so the 2 ms gate alone would no longer see a slow compare or a slow batcher:
 * 11. The static run stops measuring the compare -> perf.json says what it did: every frame incremental, no instance marked or compared, the batch reused.
 * 12. --bench-touch N changes N fills before each frame, and the compare or the patch silently becomes a full one -> the touched frames are
 *     incremental, N marked, a few instances compared (not the scene), and the batch patched. Gated like static: work p95 under 2 ms on release.
 * 13. --bench-move N (a translate: the bounds change, so the batch is rebuilt) and --bench-cold (every frame a first one) are reported
 *     with no limit: the batch is rebuilt in every frame of both, and cold compares nothing against a kept frame (damage mode "whole").
 * 14. Every drawing node touched at once (--bench-touch with more than there are) runs and reports, with no limit.
 * 15. The checking mode makes a measured run slower and its allocations wrong -> perf.json says "check": false for the measured runs, and the
 *     checked ones are separate short runs of every mode.
 * 16. The edit flags are used wrongly (without --bench, N of 0, two at once, with --script) -> usage errors, exit 2.
 *
 * Added with the warm clock (D-59): on a quiet Mac the cores stay at a low clock through a frame burst, so --bench keeps one other core busy
 * with a helper thread (--bench-clock warm, the default; quiet turns it off). The 2 ms gates run warm; quiet is only reported.
 * 17. The helper keeps running after the bench -> the bench process exits 0 by itself (the helper is joined in the destructor, a thread left
 *     joinable would end the process with a failure code) and the run returns within the timeout.
 * 18. A helper starts outside --bench -> a windowed run with no --bench says nothing about a bench clock and a bench run says "warm" or "quiet"
 *     on stderr; the helper's start is on the --bench branch only, and --bench-clock without --bench is refused (19).
 * 19. --bench-clock without --bench, with no value, or with a bad value -> usage errors, exit 2, one line.
 * 20. The helper shares the frame thread's core or slows it (default priority, no affinity, so the OS picks another core) -> measured on Windows:
 *     the work p50, p95 and p99 of warm and quiet runs, interleaved, are in the commit and in D-59; the gates are run warm.
 * 21. The report lies about the clock mode that ran -> perf.json "clock" is "warm" for the gated runs and "quiet" for --bench-clock quiet, and
 *     it agrees with the stderr line.
 *
 * Added for tools/bench/ab-stress.ts (failure 14 of tools/bench/README.md):
 * 22. The runtime script a side's exe loads (an absolute path compiled into it) is not the one beside the side's bundle, so both sides measure
 *     the same script -> ab-stress stops before the first run and names both files; also when the exe names none or a file is missing. [ab-runtime]
 *
 * Artifact: artifacts/e2e/bench/bench-static-perf.json (the whole report, every stage with p50, p95, p99, max).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PRIMARY, runExecutable } from "./examples.ts";

const DIRECTORY = join("artifacts", "e2e", "bench");
const TIMEOUT_MS = 180_000;
const WORK_LIMIT_MS = 2;

// operator new calls per frame of this scene at 0bac3df, before PaintFrame, RetainedPaint and the batched scene were kept between frames.
const ALLOCS_BEFORE_KEPT_FRAMES = 47;
const RELEASE = (process.env["SCX_PRESET"] ?? "").endsWith("release");

// What a frame of --bench-touch 64 costs in operator new: the batch the 64 ops are written into and applied from.
const ALLOCS_TOUCH = 300;

// The share of frames that must take the expected path. Not all of them: on the Mac the window can send an expose or resize while a run
// is going, and that frame is whole and rebuilt (1 of 50 in CI).
const SHARE = 0.9;

// Debug and sanitizer builds draw a short run: 2,300 frames under ASan on a paravirtual Metal device take longer than any sane timeout, and
// only a release build has a time to check.
const WARMUP = RELEASE ? 300 : 10;

const MEASURED = RELEASE ? 2000 : 50;

type Summary = { readonly count: number; readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number; readonly mean: number };

type Perf = {
  readonly type: string;
  readonly clock: string;
  readonly nodes: number;
  readonly warmup: number;
  readonly measured: number;
  readonly ms: Readonly<Record<string, Summary>>;
  readonly paint: Readonly<Record<string, Summary>> & { readonly batch: { readonly reused: number; readonly patched: number; readonly rebuilt: number } };
  readonly allocsPerFrame: { readonly counter: string; readonly firstQuarter?: Summary; readonly lastQuarter?: Summary };
  readonly damage: {
    readonly lastFrame: readonly number[];
    readonly mode: { readonly incremental: number; readonly full: number; readonly whole: number };
    readonly marked: Summary;
    readonly comparedItems: Summary;
    readonly check: boolean;
  };
  readonly edit: { readonly mode: string; readonly count: number; readonly targets: number };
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
function expectSteadyAllocations(perf: Perf, limit = ALLOCS_BEFORE_KEPT_FRAMES): void {
  const { counter, firstQuarter, lastQuarter } = perf.allocsPerFrame;

  expect(counter).toContain("operator new");
  expect(lastQuarter?.p50 ?? Infinity).toBeLessThanOrEqual(firstQuarter?.p50 ?? 0);
  expect(lastQuarter?.p50 ?? Infinity).toBeLessThanOrEqual(limit);
}

/** The frame counts of a run: the defaults on a release build, a short run otherwise. */
function frames(): string[] {
  return RELEASE ? [] : ["--bench-frames", String(MEASURED), "--warmup", String(WARMUP)];
}

describe("--bench", () => {
  test(
    "the 5,000-node scene: forced frames after a warm-up (2,000 after 300 on a release build, 50 after 10 otherwise), work p95 under 2 ms on a release build",
    async () => {
      const perf = await bench("bench-static", "scx-bench-static", RELEASE ? [] : ["--bench-frames", String(MEASURED), "--warmup", String(WARMUP)]);
      const stages = Object.values(perf.ms);

      expect(perf.type).toBe("scx-bench");
      expect(perf.clock).toBe("warm");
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

      // [11] nothing changed: nothing is marked or compared, and the batch of the frame before is drawn again.
      expect(perf.damage.mode.incremental).toBeGreaterThanOrEqual(SHARE);
      expect(perf.damage.marked.p50).toBe(0);
      expect(perf.damage.comparedItems.max).toBe(0);
      expect(perf.paint.batch.reused).toBeGreaterThanOrEqual(SHARE);
      expect(perf.damage.check).toBe(false);
      expect(perf.edit.mode).toBe("none");

      console.log(`bench-static ${RELEASE ? "release" : "non-release"}: ${perf.nodes} nodes, work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms`);

      if (RELEASE) expect(work.p95).toBeLessThan(WORK_LIMIT_MS);
    },
    TIMEOUT_MS,
  );

  test(
    "the 5,000-node scene with the damage checking mode on: 50 forced frames after 10 of every mode are checked for a missed mark, in every build",
    async () => {
      for (const [name, flags] of [["static", []], ["touch", ["--bench-touch", "64"]], ["move", ["--bench-move", "64"]], ["cold", ["--bench-cold"]]] as const) {
        const perf = await bench("bench-static-check-" + name, "scx-bench-static", ["--bench-frames", "50", "--warmup", "10", ...flags], true);

        expect(perf.measured, name).toBe(50);
        expect(perf.damage.check, name).toBe(true);
      }
    },
    TIMEOUT_MS,
  );

  test(
    "--bench-touch 64: 64 fills change before every frame; incremental, patched and gated like the static run (work p95 under 2 ms on a release build)",
    async () => {
      const perf = await bench("bench-touch", "scx-bench-static", [...frames(), "--bench-touch", "64"]);
      const work = stage(perf, "work");

      expect(perf.clock).toBe("warm");
      expect(perf.edit).toEqual({ mode: "touch", count: 64, targets: 64 });
      expect(perf.damage.mode.incremental).toBeGreaterThanOrEqual(SHARE);
      expect(perf.damage.marked.p50).toBe(64);
      expect(perf.damage.comparedItems.p50).toBeGreaterThanOrEqual(64);
      expect(perf.damage.comparedItems.max).toBeLessThan(1000);
      expect(perf.paint.batch.patched).toBeGreaterThanOrEqual(SHARE);
      expect(perf.damage.check).toBe(false);
      expect(stage(perf, "apply").p50).toBeGreaterThan(0);
      expectSteadyAllocations(perf, ALLOCS_TOUCH);

      console.log(`bench-touch ${RELEASE ? "release" : "non-release"}: work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms, damage p95 ${stage(perf, "damage").p95} ms`);

      if (RELEASE) expect(work.p95).toBeLessThan(WORK_LIMIT_MS);
    },
    TIMEOUT_MS,
  );

  test(
    "--bench-move 64 and --bench-cold: reported, no limit; the batch is rebuilt every frame, and cold compares against nothing",
    async () => {
      const move = await bench("bench-move", "scx-bench-static", [...frames(), "--bench-move", "64"]);
      const cold = await bench("bench-cold", "scx-bench-static", [...frames(), "--bench-cold"]);

      expect(move.edit).toEqual({ mode: "move", count: 64, targets: 64 });
      expect(move.damage.marked.p50).toBe(64);
      expect(move.paint.batch.rebuilt).toBeGreaterThanOrEqual(SHARE);
      expect(cold.edit.mode).toBe("cold");
      expect(cold.damage.mode.whole).toBe(1);
      expect(cold.paint.batch.rebuilt).toBeGreaterThanOrEqual(SHARE);

      for (const [name, perf] of [["move", move], ["cold", cold]] as const) {
        const work = stage(perf, "work");

        console.log(`bench-${name} ${RELEASE ? "release" : "non-release"}: work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms, damage p95 ${stage(perf, "damage").p95} ms, batch p95 ${perf.paint["batchMs"]?.p95} ms`);
      }
    },
    TIMEOUT_MS,
  );

  test(
    "--bench-touch with more nodes than the scene has touches every drawing node: reported, no limit",
    async () => {
      const perf = await bench("bench-touch-all", "scx-bench-static", [...frames(), "--bench-touch", "100000"]);
      const work = stage(perf, "work");

      expect(perf.edit.targets).toBeGreaterThan(1000);
      expect(perf.edit.targets).toBeLessThan(perf.edit.count);

      console.log(`bench-touch-all ${RELEASE ? "release" : "non-release"}: ${perf.edit.targets} nodes, work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms, damage p95 ${stage(perf, "damage").p95} ms`);
    },
    TIMEOUT_MS,
  );

  test(
    "--bench-clock quiet runs with no helper and says so; the default says warm; a run without --bench says nothing; both are reported, no limit on quiet",
    async () => {
      const short = ["--bench-frames", "50", "--warmup", "10"];
      const out = join(DIRECTORY, "hello-clock-perf.json");
      const quiet = await runExecutable("scx-bench-static", ["--bench", "--perf-out", out, "--bench-clock", "quiet", ...(RELEASE ? [] : short)], { ...PRIMARY.environment, SCX_DAMAGE_CHECK: "0" }, 150_000);

      expect(quiet.code, quiet.stderr).toBe(0);
      expect(quiet.stderr).toContain("bench clock: quiet");
      expect(quiet.stderr).not.toContain("bench clock: warm");

      // SAFETY: the runner writes this shape (engine/scx/README.md, "perf.json").
      const perf = JSON.parse(readFileSync(out, "utf8")) as Perf;
      const work = stage(perf, "work");

      expect(perf.clock).toBe("quiet");
      console.log(`bench-static quiet ${RELEASE ? "release" : "non-release"}: work p50 ${work.p50} p95 ${work.p95} p99 ${work.p99} max ${work.max} ms`);

      const warm = await runExecutable("scx-hello", ["--bench", "--bench-frames", "20", "--warmup", "5", "--bench-clock", "warm"], PRIMARY.environment, 150_000);

      expect(warm.code, warm.stderr).toBe(0);
      expect(warm.stderr).toContain("bench clock: warm");
      expect(JSON.parse(warm.stdout.trim().split("\n").at(-1) ?? "{}")["clock"]).toBe("warm");

      const plain = await runExecutable("scx-hello", ["--frames", "3"], PRIMARY.environment, 60_000);

      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stderr).not.toContain("bench clock");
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
    for (const flags of [["--bench-frames", "5"], ["--bench", "--snap", join(DIRECTORY, "x.png")], ["--bench", "--frames", "5"], ["--bench", "--bench-frames", "0"], ["--bench-clock", "warm"], ["--bench-clock", "quiet"], ["--bench", "--bench-clock", "hot"], ["--bench", "--bench-clock"], ["--bench", "--bench-clock", "--warmup", "5"], ["--bench-clock", "warm", "--snap", join(DIRECTORY, "x.png")], ["--op-words", "63", "--tree", join(DIRECTORY, "x.json")], ["--op-words", "many", "--tree", join(DIRECTORY, "x.json")], ["--bench", "--perf-out", DIRECTORY], ["--bench-touch", "5"], ["--bench", "--bench-touch", "0"], ["--bench", "--bench-move", "x"], ["--bench", "--bench-touch", "5", "--bench-move", "5"], ["--bench", "--bench-cold", "--bench-touch", "5"], ["--script", join("tools", "e2e", "fixtures", "hello-script", "tap.json"), "--bench", "--bench-touch", "5"]]) {
      const run = await runExecutable("scx-hello", flags, PRIMARY.environment);

      expect(run.code, flags.join(" ")).toBe(2);
      expect(run.stderr.trim().split("\n").filter((line) => line.startsWith("scx-hello:")).length).toBe(1);
    }
  }, TIMEOUT_MS);
});

describe("tools/bench/ab-stress.ts", () => {
  const ROOT = join(DIRECTORY, "ab-runtime");
  const RUNTIME = "scx-solid-runtime.js";

  /** A side as a build leaves it: a file with the runtime path among other bytes in place of the exe, and the bundle with the runtime beside it. */
  function side(name: string, loaded: string | undefined, beside: string | undefined): readonly [string, string] {
    const folder = join(ROOT, name);

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "app.exe"), Buffer.concat([Buffer.from([0x4d, 0x5a, 0xff, 0]), Buffer.from(loaded ?? "no path here"), Buffer.from([0, 0xfe, 0])]));
    writeFileSync(join(folder, "stress-daw.js"), "");

    if (beside !== undefined) writeFileSync(join(folder, RUNTIME), beside);

    return [join(folder, "app.exe"), join(folder, "stress-daw.js")];
  }

  function runtimeOf(name: string): string {
    return resolve(ROOT, name, RUNTIME).replaceAll("\\", "/");
  }

  async function compare(a: readonly [string, string], b: readonly [string, string]) {
    const child = Bun.spawn(["bun", "tools/bench/ab-stress.ts", "e2e-ab-runtime", ...a, ...b, "1"], { stdout: "pipe", stderr: "pipe" });
    const [stderr, code] = await Promise.all([child.stderr.text(), child.exited]);

    return { stderr, code };
  }

  test("[ab-runtime] a side whose exe loads another runtime than the one beside its bundle stops the comparison before a run", async () => {
    const good = side("good", runtimeOf("good"), "runtime a");
    const copied = await compare(good, side("copied", runtimeOf("good"), "runtime b"));

    expect(copied.code).toBe(1);
    expect(copied.stderr).toContain("new: the exe loads");
    expect(copied.stderr).toContain(runtimeOf("good"));
    expect(copied.stderr.replaceAll("\\", "/")).toContain(runtimeOf("copied"));

    const first = await compare(side("copied-first", runtimeOf("good"), "runtime c"), good);

    expect(first.stderr).toContain("baseline: the exe loads");

    const none = await compare(good, side("no-path", undefined, "runtime a"));

    expect(none.code).toBe(1);
    expect(none.stderr).toContain("names no scx-solid-runtime.js");

    const missing = await compare(good, side("missing", runtimeOf("missing"), undefined));

    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("cannot read");

    // Two files with the same bytes are the same script; the fake exe is then started and fails for another reason.
    const same = await compare(good, side("same", runtimeOf("good"), "runtime a"));

    expect(same.code).not.toBe(0);
    expect(same.stderr).not.toContain("the exe loads");
  }, TIMEOUT_MS);
});
