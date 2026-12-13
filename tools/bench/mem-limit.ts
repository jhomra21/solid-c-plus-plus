import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The macOS memory check (D-53): scx's phys_footprint 8 s after launch, minus a bare Metal window of the same size animating
 * (CVDisplayLink plus nextDrawable, no Dawn, no scx), must be under LIMIT_MB. Both runs go through bench/run.ts, so they are read by
 * the same code in the same session.
 *
 *   bun run bench:mem-limit [--runs 3] [--preset mac-release] [-- <stress-daw args>]
 */
const LIMIT_MB = 150;
const REPO_ROOT = join(import.meta.dir, "..", "..");
const DEFAULT_APP_ARGS = ["--meters", "live"];

type Median = { readonly summary: { readonly median: number } | null };

type Result = { readonly memoryPrivateWorkingSetMb: Median & { readonly values: readonly number[] } };

function flag(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);

  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback);
}

async function bench(label: string, exe: string, runs: string, appArgs: readonly string[]): Promise<Result> {
  const out = join(REPO_ROOT, "artifacts", "bench", label);
  const args = ["bun", join(REPO_ROOT, "tools", "bench", "run.ts"), "--label", label, "--exe", exe, "--runs", runs, "--no-presentmon", "--out", out, "--idle", "2"];

  if (appArgs.length > 0) args.push("--args", ...appArgs);
  mkdirSync(out, { recursive: true });
  const child = Bun.spawn(args, { stdout: "ignore", stderr: "inherit" });

  await child.exited;
  const path = join(out, "result.json");

  if (!existsSync(path)) throw new Error(`${label}: the bench wrote no result.json`);

  // SAFETY: bench/run.ts writes this shape (types.ts ResultSet).
  return JSON.parse(readFileSync(path, "utf8")) as Result;
}

function median(result: Result, label: string): number {
  const value = result.memoryPrivateWorkingSetMb.summary?.median;

  if (value === undefined) throw new Error(`${label}: no footprint was read (the app exited early)`);

  return value;
}

/**
 * Which way scx sends per-frame data to the GPU, asked of the same binary with a short headless run. On macOS it must be "mapped": if
 * a Dawn update drops BufferMapExtendedUsages the app falls back to wgpuQueueWriteBuffer and the 72 MB, and the footprint alone would
 * only show that after the fact (D-53, failure 15).
 */
async function uploadPathOf(exe: string, appArgs: readonly string[]): Promise<string> {
  const out = join(REPO_ROOT, "artifacts", "bench", "mem-limit-upload-path.json");
  const args = [exe, ...appArgs, "--headless", "--bench", "--bench-frames", "5", "--warmup", "1", "--no-batch-bench", "--perf-out", out];
  const child = Bun.spawn(args, { stdout: "ignore", stderr: "inherit" });

  if ((await child.exited) !== 0 || !existsSync(out)) throw new Error(`${exe} did not report its upload path`);
  // SAFETY: scx-stress-daw writes this shape (examples/stress-daw/report.cc, perf_json).
  const perf = JSON.parse(readFileSync(out, "utf8")) as { readonly uploadPath?: string };

  return perf.uploadPath ?? "missing";
}

async function main(): Promise<number> {
  if (process.platform !== "darwin") {
    console.log("mem-limit: macOS only (D-53)");

    return 0;
  }

  const preset = flag("--preset", "mac-release");
  const runs = flag("--runs", "3");
  const marker = process.argv.indexOf("--");
  const appArgs = marker < 0 ? DEFAULT_APP_ARGS : process.argv.slice(marker + 1);
  const bin = join(REPO_ROOT, "build", preset, "bin");
  const scx = join(bin, "scx-stress-daw");
  const bare = join(bin, "scx-bare-metal-mac");

  for (const exe of [scx, bare]) if (!existsSync(exe)) throw new Error(`${exe} is not built: bun run build ${preset}`);

  const path = await uploadPathOf(scx, appArgs);

  if (path !== "mapped") {
    console.log(`mem-limit: upload path is "${path}", not "mapped": the mapped upload is off or Dawn no longer offers BufferMapExtendedUsages (D-53): FAIL`);

    return 1;
  }

  const baseline = median(await bench("mem-limit-bare-metal", bare, runs, []), "bare Metal");
  const app = median(await bench("mem-limit-scx", scx, runs, appArgs), "scx");
  const over = app - baseline;
  const pass = over < LIMIT_MB;

  console.log(`bare Metal window: ${baseline.toFixed(1)} MB\nscx stress-daw (${appArgs.join(" ")}): ${app.toFixed(1)} MB\nscx minus bare Metal: ${over.toFixed(1)} MB (limit ${LIMIT_MB} MB): ${pass ? "PASS" : "FAIL"}`);

  return pass ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "mem-limit failed");
  process.exitCode = 1;
}
