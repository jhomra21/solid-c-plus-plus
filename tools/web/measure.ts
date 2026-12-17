import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { summarize } from "../../engine/wasm/web/stats.ts";
import { findBrowser, gpuReport, launch, openPage, stop } from "./browser.ts";
import { startServer } from "./serve.ts";

import type { Summary } from "../../engine/wasm/web/stats.ts";
import type { BenchResult, BootInfo } from "../../engine/wasm/web/report-types.ts";

/**
 * Measures examples/stress-daw in a headed Chromium browser (bun run web:measure): the same script as the native
 * --bench (300 warm-up frames, then 2,000 measured), both meter variants, one run per variant.
 *
 * "work" is what the script does inside one requestAnimationFrame callback: the app's JS, apply, layout, paint, encode and
 * submit (D-46: the frame limits are checked against work, not against the frame, which includes the wait for the display).
 * "frame" is the time between two callbacks. A run whose adapter is a software renderer is refused, never reported.
 *
 * Ways this can give wrong numbers, and what the harness does about each (the full list is in engine/wasm/README.md):
 *  - software adapter (SwiftShader): the page refuses to start; the harness stops with that message.
 *  - background throttling: the page counts frames where the document was not visible, and the run fails when any were.
 *  - a refused batch or a GPU error during the run: the run fails and prints the first one.
 *  - coarse performance.now(): reported next to the numbers, with crossOriginIsolated.
 */

const CRITERION_120_MS = 8.3;
const CRITERION_60_MS = 16.6;
const HIGH_REFRESH_HZ = 100;

type Variant = "signals" | "live";

export type VariantReport = {
  readonly variant: Variant;
  readonly boot: BootInfo;
  readonly work: Summary;
  readonly frame: Summary;
  readonly stages: Record<string, Summary>;
  readonly refreshHz: number;
  readonly criterionMs: number;
  readonly criterionPass: boolean;
  readonly timer: BenchResult["timer"];
  readonly counts: { readonly visited: number; readonly culled: number; readonly emitted: number; readonly glyphs: number };
  readonly memoryBytes: { readonly before: number; readonly after: number };
};

function argument(name: string, fallback: string): string {
  const at = Bun.argv.indexOf(name);

  return at === -1 ? fallback : (Bun.argv[at + 1] ?? fallback);
}

function medianOf(values: readonly number[]): number {
  return summarize(values).p50;
}

function reportFor(variant: Variant, boot: BootInfo, bench: BenchResult): VariantReport {
  const refreshHz = 1000 / medianOf(bench.frame);
  const criterionMs = refreshHz >= HIGH_REFRESH_HZ ? CRITERION_120_MS : CRITERION_60_MS;
  const work = summarize(bench.work);

  return {
    variant,
    boot,
    work,
    frame: summarize(bench.frame),
    stages: {
      js: summarize(bench.js),
      apply: summarize(bench.apply),
      layout: summarize(bench.layout),
      paint: summarize(bench.paint),
      acquire: summarize(bench.acquire),
      record: summarize(bench.record),
      submit: summarize(bench.submit),
    },
    refreshHz,
    criterionMs,
    criterionPass: work.p95 < criterionMs,
    timer: bench.timer,
    counts: { visited: bench.visited, culled: bench.culled, emitted: bench.emitted, glyphs: bench.glyphs },
    memoryBytes: { before: bench.memoryBytesBefore, after: bench.memoryBytesAfter },
  };
}

function problems(bench: BenchResult): string[] {
  const found: string[] = [];

  if (bench.hiddenFrames > 0) found.push(`${bench.hiddenFrames} frames ran while the page was not visible (background throttling)`);

  if (bench.refusals !== "null") found.push(`the engine refused a batch: ${bench.refusals}`);

  if (bench.gpuError !== "") found.push(`GPU error: ${bench.gpuError}`);

  return found;
}

async function measureVariant(url: string, variant: Variant, warmup: number, frames: number, launched: Awaited<ReturnType<typeof launch>>): Promise<VariantReport> {
  const page = await openPage(launched, `${url}/stress-daw.html?meters=${variant}`);

  try {
    const ready = await page.ready();

    if (ready !== "ok") throw new Error(`the page did not start: ${String(ready)}`);
    const boot = await page.json<BootInfo>("scxPage.info()");

    if (boot.device === undefined || boot.device.software) throw new Error(`not a hardware adapter: ${JSON.stringify(boot.device)}`);
    const bench = await page.json<BenchResult>(`scxPage.bench(${warmup}, ${frames})`);
    const failed = problems(bench);

    if (failed.length > 0) throw new Error(failed.join("; "));

    return reportFor(variant, boot, bench);
  } finally {
    page.close();
  }
}

function row(report: VariantReport): string {
  const fixed = (value: number): string => value.toFixed(2);

  return `| ${report.variant} | ${fixed(report.work.p50)} / ${fixed(report.work.p95)} / ${fixed(report.work.p99)} | ${fixed(report.frame.p50)} / ${fixed(report.frame.p95)} / ${fixed(report.frame.p99)} | ${report.refreshHz.toFixed(1)} Hz | < ${report.criterionMs} ms | ${report.criterionPass ? "pass" : "FAIL"} |`;
}

async function main(): Promise<number> {
  const warmup = Number(argument("--warmup", "300"));
  const frames = Number(argument("--frames", "2000"));
  const out = argument("--out", join("artifacts", "web"));
  const port = Number(argument("--port", "8123"));
  const site = argument("--site", "");
  const server = site === "" ? startServer(port) : startServer(port, resolve(site));
  const browser = findBrowser();
  const reports: VariantReport[] = [];
  let launched: Awaited<ReturnType<typeof launch>> | undefined;

  try {
    for (const variant of ["signals", "live"] as const) {
      launched = await launch(browser, 9400 + reports.length);
      reports.push(await measureVariant(`http://127.0.0.1:${server.port}`, variant, warmup, frames, launched));
      const gpu = await gpuReport(launched);

      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `gpu-${variant}.json`), JSON.stringify({ browser: launched.version, gpu }, null, 2));
      await stop(launched);
      launched = undefined;
    }
  } finally {
    if (launched !== undefined) await stop(launched);
    await server.stop(true);
  }

  writeFileSync(join(out, "stress-daw.json"), JSON.stringify({ browser: browser.name, path: browser.path, reports }, null, 2));
  console.log(`browser: ${browser.name} (${browser.path})`);
  console.log("| meters | work p50/p95/p99 (ms) | frame p50/p95/p99 (ms) | refresh | criterion (work p95) | result |");
  console.log("|---|---|---|---|---|---|");

  for (const report of reports) console.log(row(report));

  return reports.every((report) => report.criterionPass) ? 0 : 1;
}

process.exitCode = await main();
