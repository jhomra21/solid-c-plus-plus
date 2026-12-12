import { existsSync } from "node:fs";
import { join } from "node:path";

import { readRusage } from "./rusage.ts";

import type { MachineInfo, MemoryReading, PixelResult, ProbeResult, RunnerConfig, SteadyResult } from "../types.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const NS = 1e9;

/** The sampler built by CMake (tools/bench/darwin). SCX_BENCH_MAC overrides; otherwise the release build, then the debug one. */
function helperPath(): string {
  const override = Bun.env["SCX_BENCH_MAC"];
  const candidates = [override, ...["mac-release", "mac-release-jsc", "mac-debug"].map((preset) => join(REPO_ROOT, "build", preset, "bin", "scx-bench-mac"))];
  const found = candidates.find((path) => path !== undefined && existsSync(path));

  if (found === undefined) throw new Error("scx-bench-mac is not built: bun run configure mac-release && bun run build mac-release");

  return found;
}

async function text(command: readonly string[]): Promise<string> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "ignore" });
  const output = await child.stdout.text();

  await child.exited;

  return output.trim();
}

function appEnvironment(config: RunnerConfig) {
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !config.unsetEnv.includes(entry[0]));

  return { ...Object.fromEntries(inherited), ...config.env };
}

function reading(pid: number): MemoryReading | null {
  const usage = readRusage(pid);

  if (usage === null) return null;

  return {
    wsPrivateBytes: usage.footprintBytes,
    peakWorkingSetBytes: usage.peakFootprintBytes,
    privateBytes: usage.footprintBytes,
    threads: 0,
    handles: 0,
    gpuDedicatedBytes: null,
    gpuSharedBytes: null,
    gpuCounters: [],
  };
}

/** The machine's CPU use in percent over one second, from top's second sample. */
async function systemCpuPercent(): Promise<number | null> {
  const output = await text(["top", "-l", "2", "-n", "0", "-s", "1"]);
  const lines = output.split("\n").filter((line) => line.startsWith("CPU usage:"));
  const match = /([\d.]+)% idle/u.exec(lines.at(-1) ?? "");

  return match?.[1] === undefined ? null : 100 - Number(match[1]);
}

async function waitUntilQuiet(config: RunnerConfig): Promise<number | null> {
  const deadline = Date.now() + config.quietWaitSeconds * 1000;
  let load = await systemCpuPercent();

  while (config.quietMaxPercent > 0 && load !== null && load > config.quietMaxPercent && Date.now() < deadline) load = await systemCpuPercent();

  return load;
}

async function windowLines(pid: number, titleBar: number): Promise<string[]> {
  // SAFETY: scx-bench-mac prints exactly this shape for "windows".
  const parsed = JSON.parse(await text([helperPath(), "windows", String(pid), String(titleBar)])) as { lines: string[] };

  return parsed.lines;
}

async function nonSystemLibraries(exe: string): Promise<{ path: string; bytes: number }[]> {
  const output = await text(["otool", "-L", exe]);
  const paths = output.split("\n").slice(1).map((line) => line.trim().split(" ")[0] ?? "");

  return paths.filter((path) => path !== "" && !path.startsWith("/usr/lib/") && !path.startsWith("/System/")).map((path) => ({ path, bytes: 0 }));
}

export async function runSteady(config: RunnerConfig): Promise<SteadyResult> {
  const load = await waitUntilQuiet(config);
  const started = performance.now();
  const child = Bun.spawn([config.exe, ...config.args], { stdout: "ignore", stderr: "ignore", env: appEnvironment(config) });

  await Bun.sleep(Math.max(0, config.settleSeconds * 1000 - (performance.now() - started)));
  const first = reading(child.pid);
  const before = readRusage(child.pid);

  if (first === null || before === null || child.exitCode !== null) return { mode: "steady", exited: true, exitCode: child.exitCode ?? -1 };
  const windows = await windowLines(child.pid, config.titleBar);
  const qpcStart = Number(process.hrtime.bigint());

  await Bun.sleep(config.idleSeconds * 1000);
  const after = readRusage(child.pid);
  const last = reading(child.pid);
  const qpcEnd = Number(process.hrtime.bigint());

  child.kill();
  await child.exited;

  if (after === null || last === null) return { mode: "steady", exited: true };

  return {
    mode: "steady",
    exited: false,
    pid: child.pid,
    qpcFrequency: NS,
    systemCpuBeforePercent: load,
    first,
    last,
    windows,
    modules: await nonSystemLibraries(config.exe),
    children: [],
    idle: { cpuMs: (after.cpuNs - before.cpuNs) / 1e6, userMs: 0, qpcStart, qpcEnd },
  };
}

export async function runLaunch(): Promise<never> {
  throw new Error("launch by PresentMon does not exist on macOS; use the pixel-sampled launch (--pixel-bg)");
}

export async function runPixels(config: RunnerConfig): Promise<PixelResult> {
  const [left, top, right, bottom] = config.pixelRegion;
  const hex = (value: number): string => value.toString(16).padStart(6, "0");
  const output = await text([helperPath(), "pixels", hex(config.pixelBg), hex(config.pixelText), `${left},${top},${right},${bottom}`, String(config.seconds), String(config.titleBar), config.exe, ...config.args]);

  // SAFETY: scx-bench-mac prints exactly the PixelResult shape for "pixels".
  return JSON.parse(output) as PixelResult;
}

export async function runProbe(config: RunnerConfig): Promise<ProbeResult> {
  const child = Bun.spawn([config.exe, ...config.args], { stdout: "pipe", stderr: "pipe", env: appEnvironment(config) });
  const timer = setTimeout(() => child.kill(), config.seconds * 1000);
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { mode: "probe", pid: child.pid, output: `${stdout}\n${stderr}` };
}

export async function readMachine(): Promise<MachineInfo> {
  const [version, cpu, memory, gpu, power] = await Promise.all([
    text(["sw_vers", "-productVersion"]),
    text(["sysctl", "-n", "machdep.cpu.brand_string"]),
    text(["sysctl", "-n", "hw.memsize"]),
    text(["sh", "-c", "system_profiler SPDisplaysDataType | awk -F': ' '/Chipset Model/ {print $2; exit}'"]),
    text(["sh", "-c", "pmset -g | grep -E 'lowpowermode|powermode' | tr -s ' ' | tr '\\n' ';'"]),
  ]);

  return {
    os: `macOS ${version}`,
    cpu,
    memoryGb: Math.round(Number(memory) / 2 ** 30),
    powerPlan: power === "" ? "default (pmset reports no power mode)" : power,
    gpus: [{ name: gpu, driver: "Metal", mode: "integrated" }],
  };
}
