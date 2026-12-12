/**
 * bun run bench:startup -- --exe <path> [--runs 20] [--env K=V]... [--cold-cache] [--label text] [--out file.md] [--args ...]
 *
 * --cold-cache gives every launch its own empty SCX_CACHE_DIR, so each compiles its shaders (and stores them).
 *
 * The summary line gives the median, p95 (nearest rank) and range of the total, and the first run apart.
 *
 * Runs an app N times with SCX_TRACE_STARTUP=1 and prints the median and range of every startup mark
 * (D-41). The marks are milliseconds from the operating system's process creation. The app must print
 * one {"type":"startup"} JSON line to stderr, as scx-rune-hello does for its first frame.
 *
 * How this can mislead: the first run is reported apart (cold file and shader caches, antivirus scan);
 * runs that print no startup line are counted and reported, never filled in; the medians of marks are
 * medians per mark, so they need not add up to the median of the total.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

type Startup = { readonly tags: Record<string, string>; readonly pre_main_ms: number; readonly marks: readonly (readonly [string, number])[]; readonly total_ms: number };

type Sample = { readonly marks: ReadonlyMap<string, number>; readonly total: number };

function parseLine(stderr: string): Startup | undefined {
  const line = stderr.split(/\r?\n/u).find((text) => text.startsWith('{"type":"startup"'));

  // SAFETY: the app prints exactly this shape for SCX_TRACE_STARTUP=1.
  return line === undefined ? undefined : (JSON.parse(line) as Startup);
}

async function launch(exe: string, args: readonly string[], env: Record<string, string>): Promise<Startup | undefined> {
  const child = Bun.spawn([exe, ...args], { stdout: "ignore", stderr: "pipe", env: { ...process.env, SCX_TRACE_STARTUP: "1", ...env } });
  const [stderr] = await Promise.all([child.stderr.text(), child.exited]);

  return parseLine(stderr);
}

function sampleOf(run: Startup): Sample {
  return { marks: new Map([["pre_main", run.pre_main_ms], ...run.marks]), total: run.total_ms };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length === 0) return Number.NaN;

  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Nearest-rank percentile: with 20 samples p95 is the 19th smallest. */
function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN;
}

function fixed(value: number): string {
  return value.toFixed(1);
}

function table(samples: readonly Sample[], cold: Sample | undefined): string {
  const names = [...new Set(samples.flatMap((sample) => [...sample.marks.keys()]))];

  const rows = names.map((name) => {
    const values = samples.flatMap((sample) => sample.marks.get(name) ?? []);

    return { name, median: median(values), min: Math.min(...values), max: Math.max(...values), cold: cold?.marks.get(name) };
  });

  rows.sort((a, b) => a.median - b.median);
  let previous = 0;

  const lines = rows.map((row) => {
    const step = row.median - previous;

    previous = row.median;

    return `| ${row.name} | ${fixed(row.median)} | +${fixed(step)} | ${fixed(row.min)}–${fixed(row.max)} | ${row.cold === undefined ? "" : fixed(row.cold)} |`;
  });

  return ["| mark | median ms | step ms | range | cold first run |", "| --- | --- | --- | --- | --- |", ...lines].join("\n");
}

function environment(pairs: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair): [string, string] => {
      const split = pair.indexOf("=");

      if (split <= 0) throw new Error(`--env expects K=V, got ${pair}`);

      return [pair.slice(0, split), pair.slice(split + 1)];
    }),
  );
}

interface Options {
  exe: string;
  appArgs: string[];
  env: Record<string, string>;
  runs: number;
  label: string;
  coldCache: boolean;
  out: string | undefined;
}

function options(argv: readonly string[]): Options {
  const marker = argv.indexOf("--args");
  const own = (marker < 0 ? argv : argv.slice(0, marker)).filter((token) => token !== "--");
  const { values } = parseArgs({ args: own, strict: true, options: { exe: { type: "string" }, runs: { type: "string" }, env: { type: "string", multiple: true }, label: { type: "string" }, "cold-cache": { type: "boolean" }, out: { type: "string" } } });

  if (values.exe === undefined) throw new Error("usage: bun run bench:startup -- --exe <path> [--runs 20] [--env K=V] [--label text] [--out file.md] [--args ...]");

  return {
    exe: values.exe,
    appArgs: marker < 0 ? ["--frames", "1"] : argv.slice(marker + 1),
    env: environment(values.env ?? []),
    runs: Number(values.runs ?? 20),
    label: values.label ?? values.exe,
    coldCache: values["cold-cache"] === true,
    out: values.out,
  };
}

async function collect(opts: Options): Promise<{ all: Sample[]; tags: Record<string, string>; missing: number }> {
  const all: Sample[] = [];
  let tags: Record<string, string> = {};
  let missing = 0;
  const coldRoot = opts.coldCache ? mkdtempSync(join(tmpdir(), "scx-cold-")) : undefined;

  for (let index = 0; index < opts.runs + 1; index += 1) {
    // A new, empty cache directory for every launch: each one compiles its shaders.
    const coldEnv: Record<string, string> = coldRoot === undefined ? {} : { SCX_CACHE_DIR: join(coldRoot, String(index)) };
    const run = await launch(opts.exe, opts.appArgs, { ...opts.env, ...coldEnv });

    if (run === undefined) missing += 1;
    else {
      all.push(sampleOf(run));
      tags = run.tags;
    }
  }

  if (coldRoot !== undefined) rmSync(coldRoot, { recursive: true, force: true });

  return { all, tags, missing };
}

async function main(argv: readonly string[]): Promise<void> {
  const opts = options(argv);
  const { all, tags, missing } = await collect(opts);
  const [cold, ...warm] = all;
  const totals = warm.map((sample) => sample.total);
  const head = `### ${opts.label} (${JSON.stringify(tags)}, ${warm.length} warm runs, ${missing} without a report)`;
  const summary = `total to first frame: median ${fixed(median(totals))} ms, p95 ${fixed(percentile(totals, 0.95))}, range ${fixed(Math.min(...totals))}–${fixed(Math.max(...totals))}, cold first run ${cold === undefined ? "n/a" : fixed(cold.total)}`;
  const report = `${head}\n\n${table(warm, cold)}\n\n${summary}\n`;

  console.log(report);

  if (opts.out !== undefined) writeFileSync(opts.out, report);
}

await main(process.argv.slice(2));
