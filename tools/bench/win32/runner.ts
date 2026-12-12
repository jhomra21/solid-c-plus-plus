import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LaunchResult, MachineInfo, PixelResult, ProbeResult, RunnerConfig, SteadyResult } from "../types.ts";

const MARKER = "BENCH-JSON ";
const SCRIPT_DIR = import.meta.dir;

export function quoteArgument(argument: string): string {
  if (argument !== "" && !/[\s"]/u.test(argument)) return argument;

  return `"${argument.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/u, "$1$1")}"`;
}

export function argumentString(args: readonly string[]): string {
  return args.map(quoteArgument).join(" ");
}

async function powershell(script: string, extra: readonly string[], timeoutMs: number): Promise<string> {
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...extra], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const timer = setTimeout(() => child.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  if (code !== 0) throw new Error(`${script} exited ${code}: ${stderr.trim() || stdout.trim()}`);
  const line = stdout.split(/\r?\n/u).findLast((candidate) => candidate.startsWith(MARKER));

  if (line === undefined) throw new Error(`${script} printed no result: ${stdout.trim()} ${stderr.trim()}`);

  return line.slice(MARKER.length);
}

async function runRunner(config: RunnerConfig): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "scx-bench-"));
  const file = join(directory, "config.json");

  try {
    writeFileSync(file, JSON.stringify(config));

    return await powershell(join(SCRIPT_DIR, "runner.ps1"), [file], (config.settleSeconds + config.idleSeconds + config.seconds + config.quietWaitSeconds + 60) * 1000);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function runSteady(config: RunnerConfig): Promise<SteadyResult> {
  // SAFETY: runner.ps1 is part of this directory and prints exactly this shape for mode "steady".
  return JSON.parse(await runRunner({ ...config, mode: "steady" })) as SteadyResult;
}

export async function runLaunch(config: RunnerConfig): Promise<LaunchResult> {
  // SAFETY: runner.ps1 is part of this directory and prints exactly this shape for mode "launch".
  return JSON.parse(await runRunner({ ...config, mode: "launch" })) as LaunchResult;
}

export async function runPixels(config: RunnerConfig): Promise<PixelResult> {
  // SAFETY: runner.ps1 is part of this directory and prints exactly this shape for mode "pixels".
  return JSON.parse(await runRunner({ ...config, mode: "pixels" })) as PixelResult;
}

export async function runProbe(config: RunnerConfig): Promise<ProbeResult> {
  // SAFETY: runner.ps1 is part of this directory and prints exactly this shape for mode "probe".
  return JSON.parse(await runRunner({ ...config, mode: "probe" })) as ProbeResult;
}

export async function readMachine(): Promise<MachineInfo> {
  // SAFETY: machine.ps1 is part of this directory and prints exactly this shape.
  return JSON.parse(await powershell(join(SCRIPT_DIR, "machine.ps1"), [], 60_000)) as MachineInfo;
}
