import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { parseOptions } from "./args.ts";
import { binaryReport } from "./binary.ts";
import { debugBuildProblem, shadowedDlls, strayModules, windowGuards } from "./guards.ts";
import { loadPlatform } from "./platform.ts";
import { megabytes, renderMarkdown } from "./report.ts";
import { round, summarize } from "./stats.ts";

import type { Platform } from "./platform.ts";
import type { BenchOptions, GuardReport, MachineInfo, MetricValue, PresentMonStatus, PresentSample, ResultSet, RunnerConfig, SteadyResult } from "./types.ts";

const LAUNCH_SECONDS = 6;
const PIXEL_TIMEOUT_SECONDS = 15;
const QUIET_WAIT_SECONDS = 30;
const DEBUG_RUNTIME = /(ucrtbased|vcruntime\d+d|msvcp\d+d)\.dll$/iu;
const INHERITED_PREFIXES = ["RUNE_", "WGPU_", "HELLO_FLOOR_", "SCX_"];

function log(message: string): void {
  console.error(`[bench] ${message}`);
}

function inheritedToRemove(options: BenchOptions): string[] {
  return Object.keys(process.env).filter((name) => INHERITED_PREFIXES.some((prefix) => name.startsWith(prefix)) && !(name in options.env));
}

function configFor(options: BenchOptions, mode: RunnerConfig["mode"]): RunnerConfig {
  return {
    mode,
    exe: resolve(options.exe),
    args: options.args,
    titleBar: options.titleBar,
    argumentString: options.args.map((argument) => (/[\s"]/u.test(argument) ? `"${argument.replaceAll('"', '\\"')}"` : argument)).join(" "),
    env: options.env,
    unsetEnv: inheritedToRemove(options),
    settleSeconds: options.settleSeconds,
    idleSeconds: options.idleSeconds,
    seconds: LAUNCH_SECONDS,
    quietMaxPercent: mode === "steady" ? options.quietMaxPercent : 0,
    quietWaitSeconds: mode === "steady" ? QUIET_WAIT_SECONDS : 0,
    pixelBg: options.pixel?.bg ?? 0,
    pixelText: options.pixel?.text ?? 0,
    pixelRegion: options.pixel?.region ?? [0, 0, 1, 1],
  };
}

async function git(directory: string, args: readonly string[]): Promise<string> {
  const child = Bun.spawn(["git", "-C", directory, ...args], { stdout: "pipe", stderr: "ignore" });
  const text = await child.stdout.text();

  return (await child.exited) === 0 ? text.trim() : "";
}

async function projectOf(options: BenchOptions): Promise<{ readonly name: string; readonly commit: string; readonly warning: string | null }> {
  const directory = dirname(resolve(options.exe));
  const root = await git(directory, ["rev-parse", "--show-toplevel"]);
  const head = options.projectCommit === "" ? await git(directory, ["rev-parse", "HEAD"]) : options.projectCommit;
  const dirty = options.projectCommit === "" && head !== "" && (await git(root, ["status", "--porcelain", "--untracked-files=no"])) !== "";
  const name = options.projectName === "" ? basename(root) : options.projectName;

  return { name, commit: head === "" ? "unknown" : `${head}${dirty ? "-dirty" : ""}`, warning: head === "" ? "the project's commit could not be read; pass --commit" : null };
}

async function readAdapter(platform: Platform, options: BenchOptions): Promise<string> {
  const base = configFor(options, "probe");
  const probe = await platform.probe({ ...base, env: { ...options.env, ...options.probeEnv }, seconds: 4 });
  const lines = probe.output.split(/\r?\n/u).filter((line) => /adapter|GPU "/iu.test(line));

  return [options.adapterNote, ...lines.slice(0, 2).map((line) => line.trim())].filter((part) => part !== "").join(" | ");
}

type PixelOutcome = { readonly warm: number[]; cold: number | null; readonly notes: string[]; readonly medianGaps: number[]; maxGap: number };

/** Launch by pixels: from process creation to the first sample that shows the label, in ms. A run with no hit is counted and reported, never filled in. */
async function pixelPhase(platform: Platform, options: BenchOptions): Promise<PixelOutcome | null> {
  if (options.pixel === null) return null;
  const outcome: PixelOutcome = { warm: [], cold: null, notes: [], medianGaps: [], maxGap: 0 };

  for (let run = 1; run <= options.pixelRuns; run += 1) {
    const { sample, t0Qpc, qpcFrequency } = await platform.pixelLaunch({ ...configFor(options, "pixels"), seconds: PIXEL_TIMEOUT_SECONDS });

    if (sample.hitQpc === 0) {
      outcome.notes.push(`run ${run}: the label never showed (${sample.samples} samples, ${sample.occluded} occluded, last match ${sample.lastMatched} px, background ${sample.lastBgOk ? "ok" : "wrong"})`);
      continue;
    }

    const ms = ((sample.hitQpc - t0Qpc) / qpcFrequency) * 1000;

    log(`pixel launch ${run}/${options.pixelRuns}: ${round(ms, 1)} ms (${sample.samples} samples, ${sample.occluded} occluded, ${sample.flash} flash, gap median ${sample.gapMedianMs} ms, max ${sample.gapMaxMs} ms)`);
    outcome.medianGaps.push(sample.gapMedianMs);
    outcome.maxGap = Math.max(outcome.maxGap, sample.gapMaxMs);

    if (outcome.cold === null) outcome.cold = ms;
    else outcome.warm.push(ms);

    if (sample.flash > 0) {
      outcome.notes.push(`run ${run}: FLASH: ${sample.flash} samples saw the window showing neither the background nor the label`);
      log(`pixel launch ${run}: FLASH: ${sample.flash} samples saw the window showing neither the background nor the label`);
    }

    if (sample.occluded > 0) outcome.notes.push(`run ${run}: ${sample.occluded} samples saw another window over the label`);
  }

  return outcome;
}

type LaunchOutcome = { readonly warm: number[]; readonly presentCall: number[]; cold: number | null; readonly notes: string[]; withoutDisplayTime: number };

/** Screen time: the first present that PresentMon saw reach the display (its CPU start plus display latency); falls back to the first present call. */
function launchMsOf(presents: readonly PresentSample[], t0: number, frequency: number): { readonly screen: number; readonly call: number; readonly displayKnown: boolean } | null {
  const first = presents[0];

  if (first === undefined) return null;
  const screen = presents.find((sample) => sample.screenQpc !== null)?.screenQpc ?? null;

  return { screen: (((screen ?? first.qpc) - t0) / frequency) * 1000, call: ((first.qpc - t0) / frequency) * 1000, displayKnown: screen !== null };
}

async function launchPhase(platform: Platform, presentMon: PresentMonStatus, options: BenchOptions): Promise<LaunchOutcome> {
  const outcome: LaunchOutcome = { warm: [], presentCall: [], cold: null, notes: [], withoutDisplayTime: 0 };

  if (!presentMon.available) return { ...outcome, notes: [presentMon.reason] };
  mkdirSync(join(options.outDir, "launch"), { recursive: true });

  // An app that presents once and then idles can have that single present lost by PresentMon, so a launch with no present is retried
  // (up to three attempts per wanted sample) and the loss is reported. Retried launches are kept in the CSV folder under their attempt number.
  let attempt = 0;

  while (outcome.warm.length + (outcome.cold === null ? 0 : 1) < options.launchRuns && attempt < options.launchRuns * 3) {
    attempt += 1;
    const csv = join(options.outDir, "launch", `attempt-${attempt}.csv`);
    const { run, presents } = await platform.captureLaunch(presentMon.path, configFor(options, "launch"), csv);
    const ms = launchMsOf(presents, run.t0Qpc, run.qpcFrequency);

    log(`launch attempt ${attempt}: ${ms === null ? "no present seen" : `screen ${round(ms.screen, 1)} ms, first present call ${round(ms.call, 1)} ms`}`);
    record(outcome, ms, `attempt ${attempt} saw no present from pid ${run.pid}`);
  }

  return outcome;
}

function record(outcome: LaunchOutcome, ms: ReturnType<typeof launchMsOf>, missing: string): void {
  if (ms === null) {
    outcome.notes.push(missing);

    return;
  }

  if (!ms.displayKnown) outcome.withoutDisplayTime += 1;

  if (outcome.cold === null && outcome.warm.length === 0) {
    outcome.cold = ms.screen;

    return;
  }

  outcome.warm.push(ms.screen);
  outcome.presentCall.push(ms.call);
}

async function steadyPhase(platform: Platform, options: BenchOptions): Promise<SteadyResult[]> {
  const runs: SteadyResult[] = [];

  for (let index = 0; index < options.runs; index += 1) {
    const run = await platform.steady(configFor(options, "steady"));

    log(`steady ${index + 1}/${options.runs}: ${run.exited ? `exited early (${run.exitCode})` : `${round(megabytes(run.first?.wsPrivateBytes ?? 0), 1)} MB`}`);
    runs.push(run);
  }

  return runs;
}

async function idlePresents(platform: Platform, presentMon: PresentMonStatus, options: BenchOptions): Promise<MetricValue> {
  if (!presentMon.available) return { summary: null, values: [], note: presentMon.reason };
  const { run, presents } = await platform.capturePresents(presentMon.path, configFor(options, "steady"), join(options.outDir, "presents.csv"));
  const idle = run.idle;

  if (idle === undefined) return { summary: null, values: [], note: "the app exited before the idle window" };
  const count = presents.filter((sample) => sample.qpc >= idle.qpcStart && sample.qpc <= idle.qpcEnd).length;

  return { summary: summarize([count]), values: [count], note: "one dedicated PresentMon run, separate from the memory runs" };
}

function metric(values: readonly number[], note: string): MetricValue {
  return { summary: summarize(values), values, note };
}

function alive(runs: readonly SteadyResult[]): SteadyResult[] {
  return runs.filter((run) => !run.exited && run.first !== undefined && run.idle !== undefined);
}

function collect(runs: readonly SteadyResult[]): Record<"ws" | "bytes" | "gpu" | "growth" | "cpu" | "peak", number[]> {
  const columns: Record<"ws" | "bytes" | "gpu" | "growth" | "cpu" | "peak", number[]> = { ws: [], bytes: [], gpu: [], growth: [], cpu: [], peak: [] };

  for (const run of alive(runs)) {
    const { first, last, idle, qpcFrequency } = run;

    if (first === undefined || last === undefined || idle === undefined || qpcFrequency === undefined) continue;
    columns.ws.push(megabytes(first.wsPrivateBytes));
    columns.bytes.push(megabytes(first.privateBytes));
    columns.peak.push(megabytes(first.peakWorkingSetBytes));
    columns.growth.push(megabytes(last.wsPrivateBytes - first.wsPrivateBytes));
    columns.cpu.push(idle.cpuMs / ((idle.qpcEnd - idle.qpcStart) / qpcFrequency));

    if (first.gpuDedicatedBytes !== null) columns.gpu.push(megabytes(first.gpuDedicatedBytes));
  }

  return columns;
}

type Setup = {
  readonly options: BenchOptions;
  readonly platform: Platform;
  readonly machine: MachineInfo;
  readonly project: { readonly name: string; readonly commit: string; readonly warning: string | null };
  readonly adapter: string;
  readonly presentMon: PresentMonStatus;
};

type Measured = { readonly launch: LaunchOutcome; readonly runs: SteadyResult[]; readonly presents: MetricValue; readonly pixels: PixelOutcome | null };

function runGuards(runs: readonly SteadyResult[], options: BenchOptions, platform: Platform): GuardReport {
  const good = alive(runs);
  const first = good[0];

  if (first === undefined) return { guards: [], warnings: ["GUARD FAILED: the app exited before every read"], size: "unknown", dpi: 0 };
  const result = windowGuards(first, options.expectLogical);
  const modules = good.flatMap((run) => run.modules ?? []);
  const sizes = new Set(good.map((run) => windowGuards(run, options.expectLogical).size));
  const children = good.flatMap((run) => run.children ?? []);
  const loud = good.filter((run) => (run.systemCpuBeforePercent ?? 0) > options.quietMaxPercent);

  result.guards.push(`${good.length} of ${runs.length} runs reached both reads`, `profile recorded as "${options.profile}", no debug CRT loaded`);
  result.guards.push(children.length > 0 ? "" : "no child processes: the measured pid is the app");

  const problems: [boolean, string][] = [
    [good.length < runs.length, "GUARD FAILED: some runs exited before the reads"],
    [modules.some((module) => DEBUG_RUNTIME.test(module.path)), "GUARD FAILED: a debug C runtime is loaded: this is a debug build"],
    [sizes.size > 1, `GUARD FAILED: the window size changed between runs: ${[...sizes].join(" vs ")}`],
    [children.length > 0, `GUARD FAILED: the app has child processes (${children.join(", ")}); only the main process is counted`],
    [loud.length > 0, `warning: the machine was busier than ${options.quietMaxPercent}% CPU before ${loud.length} runs (turbo/thermal noise): see the range`],
  ];

  for (const [failed, message] of problems) if (failed) result.warnings.push(message);
  result.guards.splice(0, result.guards.length, ...result.guards.filter((line) => line !== ""));
  result.warnings.push(...shadowedDlls(options.exe, modules, platform.systemRoots), ...new Set(strayModules(options.exe, modules, platform.systemRoots)));

  return result;
}

function growthWarning(growth: readonly number[], ws: readonly number[]): string[] {
  const g = summarize(growth)?.median ?? 0;
  const w = summarize(ws)?.median ?? 1;

  return g > 0.05 * w ? [`warning: the working set was still growing at the read (+${round(g, 1)} MB over the idle window); the read is too early`] : [];
}

async function prepare(options: BenchOptions): Promise<Setup> {
  if (!existsSync(options.exe)) throw new Error(`${options.exe} does not exist`);
  const problem = debugBuildProblem(options);

  if (problem !== null) throw new Error(`refusing to measure: ${problem}. Pass --allow-debug to override.`);
  const platform = await loadPlatform();
  const machine = await platform.machine();
  const project = await projectOf(options);

  mkdirSync(options.outDir, { recursive: true });
  const adapter = await readAdapter(platform, options);
  const presentMon: PresentMonStatus = options.skipPresentMon ? { available: false, reason: "skipped (--no-presentmon)" } : await platform.presentMon();

  log(`adapter: ${adapter}; PresentMon: ${presentMon.available ? presentMon.version : presentMon.reason}`);

  return { options, platform, machine, project, adapter, presentMon };
}

async function measure(setup: Setup): Promise<Measured> {
  const { platform, presentMon, options } = setup;
  const launch = await launchPhase(platform, presentMon, options);
  const runs = await steadyPhase(platform, options);
  const presents = await idlePresents(platform, presentMon, options);
  const pixels = await pixelPhase(platform, options);

  return { launch, runs, presents, pixels };
}

function collectWarnings(setup: Setup, measured: Measured, checked: GuardReport, columns: ReturnType<typeof collect>): string[] {
  const { presentMon, project } = setup;
  const { launch } = measured;
  const missed = launch.notes.length;
  const lost = presentMon.available && missed > 0 ? [`warning: PresentMon saw no present from the app in ${missed} launch attempts, which were retried (${launch.presentCall.length + (launch.cold === null ? 0 : 1)} samples kept). If the lost ones were systematically slower or faster, the median is biased; see launch/attempt-N.csv`] : [];

  const blind = launch.withoutDisplayTime > 0 ? [`warning: PresentMon gave no display time for ${launch.withoutDisplayTime} launch samples (the present never resolved before the capture ended); for those the value is the first present call, an earlier bound than "on screen"`] : [];

  const pixelNotes = (measured.pixels?.notes ?? []).map((note) => `warning: pixel launch ${note}`);
  const coarse = measured.pixels !== null && measured.pixels.maxGap > 20 ? ["warning: the pixel sampler's largest gap between samples was over 20 ms, so some launch times are up to that much late (README P1)"] : [];

  return [...checked.warnings, ...pixelNotes, ...coarse, ...lost, ...blind, ...growthWarning(columns.growth, columns.ws), ...(project.warning === null ? [] : [project.warning])];
}

function pixelFields(pixels: PixelOutcome | null): Pick<ResultSet, "launchPixelMs" | "launchPixelColdMs" | "pixelResolutionMs"> {
  if (pixels === null) return { launchPixelMs: metric([], "not run (no --pixel-bg)"), launchPixelColdMs: null, pixelResolutionMs: null };
  const gaps = summarize(pixels.medianGaps);

  return {
    launchPixelMs: metric(pixels.warm, pixels.notes[0] ?? "no hits"),
    launchPixelColdMs: pixels.cold,
    pixelResolutionMs: gaps === null ? null : { gapMedian: round(gaps.median, 2), gapMax: round(pixels.maxGap, 1) },
  };
}

function assemble(setup: Setup, measured: Measured): ResultSet {
  const { options, platform, machine, project, adapter, presentMon } = setup;
  const { launch, runs, presents, pixels } = measured;
  const columns = collect(runs);
  const checked = runGuards(runs, options, platform);
  const first = alive(runs)[0];
  const removed = inheritedToRemove(options);

  if (removed.length > 0) checked.guards.push(`removed from the app's environment: ${removed.join(", ")}`);

  return {
    schema: 1,
    platform: platform.name,
    label: options.label,
    createdAt: new Date().toISOString(),
    project: { name: project.name, commit: project.commit, profile: options.profile },
    machine,
    command: { exe: resolve(options.exe), args: options.args, env: options.env },
    settings: { runs: options.runs, launchRuns: options.launchRuns, settleSeconds: options.settleSeconds, idleSeconds: options.idleSeconds },
    adapterNote: adapter,
    window: { lines: first?.windows ?? [], logicalClient: checked.size, dpi: checked.dpi, expected: options.expectLogical },
    memoryPrivateWorkingSetMb: metric(columns.ws, "app exited before the read"),
    memoryPrivateBytesMb: metric(columns.bytes, "app exited before the read"),
    gpuDedicatedMb: metric(columns.gpu, "no GPU Process Memory counter for the pid"),
    memoryGrowthMb: metric(columns.growth, "app exited before the read"),
    launchMs: metric(launch.warm, launch.notes[0] ?? "no runs"),
    launchFirstPresentCallMs: metric(launch.presentCall, launch.notes[0] ?? "no runs"),
    launchColdMs: launch.cold,
    peakWorkingSetMb: metric(columns.peak, "app exited before the read"),
    ...pixelFields(pixels),
    idleCpuMsPerSecond: metric(columns.cpu, "app exited before the idle window"),
    idlePresents: presents,
    binary: binaryReport(options.exe, first?.modules ?? [], options.ship, platform.systemRoots),
    presentMon,
    guards: checked.guards,
    warnings: collectWarnings(setup, measured, checked, columns),
  };
}

async function main(): Promise<number> {
  const setup = await prepare(parseOptions(process.argv.slice(2)));
  const result = assemble(setup, await measure(setup));

  writeFileSync(join(setup.options.outDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(setup.options.outDir, "result.md"), renderMarkdown(result));
  console.log(renderMarkdown(result));

  return result.warnings.some((line) => line.startsWith("GUARD FAILED")) ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "bench failed");
  process.exitCode = 1;
}
