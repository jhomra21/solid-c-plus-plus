/**
 * Interleaved A/B of scx-stress-daw's work time: A is a baseline build kept in a folder (the exe and its bundle), B is the
 * current release build. Each round runs A then B in fresh processes, N rounds, for both meter variants. Writes the raw
 * perf.json of every run and a summary to artifacts/bench/<name>/.
 *
 *   bun tools/bench/ab-stress.ts <name> <baseline-exe> <baseline-bundle> <new-exe> <new-bundle> [runs]
 *
 * Fails when a run exits non-zero, when its perf file has no work times, and when a side's exe loads another Solid runtime script than the
 * one beside its bundle (failure 14 of README.md): the path is compiled into the exe, so a copied exe runs its build folder's script.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Side = { readonly label: string; readonly exe: string; readonly bundle: string };

type Perf = {
  readonly ms: {
    readonly work: { readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number };
    readonly paint: { readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number };
    readonly js: { readonly p50: number; readonly p95: number };
  };
  readonly allocsPerFrame: { readonly all?: { readonly p50: number } };
  readonly batch: { readonly medianMs: number } | null;
};

const [name, aExe, aBundle, bExe, bBundle, runsArgument] = process.argv.slice(2);

if (name === undefined || aExe === undefined || aBundle === undefined || bExe === undefined || bBundle === undefined) {
  throw new Error("usage: bun tools/bench/ab-stress.ts <name> <baseline-exe> <baseline-bundle> <new-exe> <new-bundle> [runs]");
}

const RUNS = Number(runsArgument ?? 10);
const OUT = join("artifacts", "bench", name);

const SIDES: readonly Side[] = [
  { label: "baseline", exe: aExe, bundle: aBundle },
  { label: "new", exe: bExe, bundle: bBundle },
];

mkdirSync(OUT, { recursive: true });

const RUNTIME = "scx-solid-runtime.js";

/** The runtime script an exe loads: the string literal in its bytes that ends in the script's name. */
function runtimePathIn(side: Side): string {
  const bytes = readFileSync(side.exe);
  const found = bytes.indexOf(RUNTIME);

  if (found < 0) throw new Error(`${side.label}: ${side.exe} names no ${RUNTIME}, so what it runs is unknown`);

  return bytes.toString("utf8", bytes.lastIndexOf(0, found) + 1, found + RUNTIME.length);
}

function readScript(side: Side, path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (failure) {
    throw new Error(`${side.label}: cannot read ${path}`, { cause: failure });
  }
}

/** Checked before each run, because a build in between replaces the file the exe loads. */
function checkRuntime(side: Side, loaded: string): void {
  const beside = resolve(dirname(side.bundle), RUNTIME);

  if (readScript(side, loaded).equals(readScript(side, beside))) return;
  throw new Error(`${side.label}: the exe loads ${loaded}, which is not the script beside its bundle, ${beside}. Build this side in its own worktree.`);
}

const loadedRuntimes = new Map(SIDES.map((side) => [side, runtimePathIn(side)]));

for (const [side, loaded] of loadedRuntimes) checkRuntime(side, loaded);

async function once(side: Side, meters: string, round: number): Promise<Perf> {
  checkRuntime(side, loadedRuntimes.get(side) ?? "");
  const path = join(OUT, side.label + "-" + meters + "-" + String(round) + ".json");
  const child = Bun.spawn([side.exe, "--meters", meters, "--bench", "--bundle", side.bundle, "--perf-out", path], { stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error(side.label + " " + meters + " round " + String(round) + " exited " + String(code) + ": " + stderr);
  // SAFETY: --perf-out writes the stress-daw report (examples/stress-daw/report.cc); only the fields read here are typed.
  const perf = JSON.parse(readFileSync(path, "utf8")) as Perf;

  if (Number.isNaN(perf.ms.work.p95)) throw new Error(path + " has no work times");

  return perf;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((x, y) => x - y);

  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

const summary: Record<string, Record<string, Record<string, number | readonly number[]>>> = {};

for (const meters of ["signals", "live"]) {
  const baseline: Perf[] = [];
  const fresh: Perf[] = [];
  const runs = { baseline, new: fresh };

  for (let round = 0; round < RUNS; round += 1) {
    for (const side of SIDES) runs[side.label === "new" ? "new" : "baseline"].push(await once(side, meters, round));
  }

  for (const side of SIDES) {
    const list = runs[side.label === "new" ? "new" : "baseline"];
    const stat = (pick: (perf: Perf) => number): number => median(list.map(pick));

    summary[meters] ??= {};
    // SAFETY: summary[meters] was just created above.
    (summary[meters] as Record<string, Record<string, number | readonly number[]>>)[side.label] = {
      p50: stat((perf) => perf.ms.work.p50),
      p95: stat((perf) => perf.ms.work.p95),
      p99: stat((perf) => perf.ms.work.p99),
      max: stat((perf) => perf.ms.work.max),
      paintP50: stat((perf) => perf.ms.paint.p50),
      paintP95: stat((perf) => perf.ms.paint.p95),
      paintP99: stat((perf) => perf.ms.paint.p99),
      worstMax: Math.max(...list.map((perf) => perf.ms.work.max)),
      p95PerRun: list.map((perf) => perf.ms.work.p95),
      jsP50: stat((perf) => perf.ms.js.p50),
      jsP95: stat((perf) => perf.ms.js.p95),
      allocsPerFrame: stat((perf) => perf.allocsPerFrame.all?.p50 ?? Number.NaN),
      batchMedianMs: stat((perf) => perf.batch?.medianMs ?? Number.NaN),
    };
  }
}

writeFileSync(join(OUT, "summary.json"), JSON.stringify({ runs: RUNS, machine: process.platform + " " + process.arch, summary }, null, 2) + "\n");

console.log(JSON.stringify(summary, null, 2));
