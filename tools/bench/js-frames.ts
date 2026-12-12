/**
 * bun run bench:js-frames -- --exe <path> [--updates 1000] [--repeats 5] [--label text] [--out file.md] [--args ...]
 *
 * Runs a Solid example headless with --bench-updates N (one scxApp update/toggle call per frame, then the rest of the frame:
 * microtask drain, apply, layout, draw) and reports the percentiles of the JS part of the frame. The JS part is the time inside
 * the engine for that frame: the call, the frame hook and the microtask drain (Session::js_time), so it includes the cost of
 * entering and leaving the engine and excludes decode, layout and the GPU. The app prints one {"type":"bench"} line on stdout.
 *
 * How this can mislead: a frame is a few microseconds of JS, so the timer's own cost (about 40 ns for steady_clock on Apple
 * silicon, twice per timed section) is inside every number and is the same for both engines. The first frames include JIT
 * tier-up and are kept: p99 over 1000 frames is the tenth-worst frame, which is where a compile pause would show. Each
 * repeat is a fresh process, so the repeats show the run-to-run spread; the pooled percentiles use every frame of every repeat.
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

type BenchLine = { readonly type: string; readonly backend: string; readonly version: string; readonly updates: number; readonly jsNs: readonly number[]; readonly frameNs: readonly number[] };

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? Number.NaN;
}

function micro(nanoseconds: number): string {
  return (nanoseconds / 1000).toFixed(1);
}

async function once(exe: string, args: readonly string[]): Promise<BenchLine> {
  const child = Bun.spawn([exe, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  const line = stdout.split(/\r?\n/u).find((text) => text.startsWith('{"type":"bench"'));

  if (code !== 0 || line === undefined) throw new Error(`${exe} exited ${code} with no bench line: ${stderr.slice(0, 300)}`);

  // SAFETY: the app prints exactly this shape for --bench-updates.
  return JSON.parse(line) as BenchLine;
}

function row(label: string, values: readonly number[]): string {
  return `| ${label} | ${micro(percentile(values, 0.5))} | ${micro(percentile(values, 0.95))} | ${micro(percentile(values, 0.99))} | ${micro(Math.max(...values))} |`;
}

async function main(argv: readonly string[]): Promise<void> {
  const marker = argv.indexOf("--args");
  const own = (marker < 0 ? argv : argv.slice(0, marker)).filter((token) => token !== "--");
  const { values } = parseArgs({ args: own, strict: true, options: { exe: { type: "string" }, updates: { type: "string" }, repeats: { type: "string" }, label: { type: "string" }, out: { type: "string" } } });

  if (values.exe === undefined) throw new Error("usage: bun run bench:js-frames -- --exe <path> [--updates 1000] [--repeats 5] [--args ...]");
  const updates = String(values.updates ?? 1000);
  const runs: BenchLine[] = [];

  for (let index = 0; index < Number(values.repeats ?? 5); index += 1) runs.push(await once(values.exe, [...(marker < 0 ? [] : argv.slice(marker + 1)), "--bench-updates", updates]));
  const first = runs[0];

  if (first === undefined) throw new Error("no runs");
  const pooled = runs.flatMap((run) => run.jsNs);
  const frames = runs.flatMap((run) => run.frameNs);

  const report = [
    `### ${values.label ?? values.exe}: ${first.backend} ${first.version}, ${runs.length} runs of ${updates} frames`,
    "",
    "| microseconds | p50 | p95 | p99 | max |",
    "| --- | --- | --- | --- | --- |",
    row("JS part of the frame (pooled)", pooled),
    ...runs.map((run, index) => row(`JS part, run ${index + 1}`, run.jsNs)),
    row("whole frame (pooled)", frames),
    "",
  ].join("\n");

  console.log(report);

  if (values.out !== undefined) writeFileSync(values.out, report);
}

await main(process.argv.slice(2));
