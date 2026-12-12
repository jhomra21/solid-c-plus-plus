import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runLaunch, runSteady } from "./runner.ts";

import type { LaunchResult, PresentMonStatus, PresentSample, RunnerConfig, SteadyResult } from "../types.ts";

/** The session name keeps a harness capture apart from any PresentMon the user is running. */
const SESSION = "scxbench";
const FIX = 'net localgroup "Performance Log Users" <your user> /add (from an administrator shell), then sign out and in';

type Lock = { readonly version: string; readonly url: string; readonly sha256: string };

function repositoryRoot(): string {
  return join(import.meta.dir, "..", "..", "..");
}

function readLock(): Lock {
  // SAFETY: presentmon.lock.json is committed next to this module with exactly these fields.
  return JSON.parse(readFileSync(join(import.meta.dir, "..", "presentmon.lock.json"), "utf8")) as Lock;
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

async function download(lock: Lock, path: string): Promise<void> {
  const response = await fetch(lock.url);

  if (!response.ok) throw new Error(`downloading ${lock.url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256(bytes);

  if (actual !== lock.sha256) throw new Error(`PresentMon SHA-256 mismatch: expected ${lock.sha256}, got ${actual}. Nothing was written.`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, bytes);
}

async function etwDenied(path: string): Promise<boolean> {
  const child = Bun.spawn([path, "--timed", "1", "--terminate_after_timed", "--no_csv", "--no_console_stats", "--session_name", `${SESSION}-probe`], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return code !== 0 && /access denied|administrative privileges/iu.test(stdout + stderr);
}

/** Downloads the pinned PresentMon on first use, checks its SHA-256 every time, and checks that this user may start an ETW session. */
export async function presentMonStatus(): Promise<PresentMonStatus> {
  const lock = readLock();
  const path = join(repositoryRoot(), "artifacts", "bench", "tools", `PresentMon-${lock.version}-x64.exe`);

  try {
    if (!existsSync(path)) await download(lock, path);
    const actual = sha256(readFileSync(path));

    if (actual !== lock.sha256) {
      rmSync(path);
      throw new Error(`${path} did not match the pinned SHA-256 and was deleted.`);
    }
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : "PresentMon download failed" };
  }

  if (await etwDenied(path)) return { available: false, reason: `unknown (no ETW rights). Run: ${FIX}` };

  return { available: true, path, version: lock.version, sha256: lock.sha256 };
}

async function sessionRunning(): Promise<boolean> {
  const child = Bun.spawn(["logman.exe", "query", "-ets"], { stdout: "pipe", stderr: "ignore" });
  const text = await child.stdout.text();

  await child.exited;

  return text.split(/\r?\n/u).some((line) => line.startsWith(SESSION + " ") || line.startsWith(SESSION + "\t"));
}

/** The CSV appears before the ETW session does, so wait for the session itself: a present before it starts is lost. */
async function waitForSession(path: string, milliseconds: number): Promise<void> {
  const deadline = Date.now() + milliseconds;

  while (!(existsSync(path) && (await sessionRunning())) && Date.now() < deadline) await Bun.sleep(100);

  if (!(await sessionRunning())) throw new Error(`PresentMon's ETW session "${SESSION}" did not start within ${milliseconds} ms`);
  // The session exists before its consumer has finished the process rundown; presents from a process that starts in that gap vanish.
  await Bun.sleep(1500);
}

/** Starts PresentMon and waits for its session; a session that does not come up in time is killed and started again, up to three times. */
async function startMonitor(path: string, args: readonly string[], csv: string): Promise<ReturnType<typeof Bun.spawn>> {
  let lastError = new Error("PresentMon did not start");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    rmSync(csv, { force: true });
    const monitor = Bun.spawn([path, ...args], { stdout: "ignore", stderr: "pipe" });

    try {
      await waitForSession(csv, 8000);

      return monitor;
    } catch (error) {
      monitor.kill();
      await monitor.exited;
      lastError = error instanceof Error ? error : lastError;
    }
  }

  throw lastError;
}

type Captured<T> = { readonly run: T; readonly presents: readonly PresentSample[] };

type Identity = { readonly pid: number; readonly frequency: number };

async function capture<T>(path: string, seconds: number, csv: string, run: () => Promise<T>, identity: (run: T) => Identity): Promise<Captured<T>> {
  rmSync(csv, { force: true });
  // No --process_name: a process this shell started is "<unknown>" to a non-elevated PresentMon and the filter would drop it.
  // Every present is captured and the app is picked out by pid afterwards.
  const args = ["--output_file", csv, "--qpc_time", "--v2_metrics", "--no_console_stats", "--stop_existing_session", "--session_name", SESSION, "--timed", String(Math.ceil(seconds) + 6), "--terminate_after_timed"];
  const monitor = await startMonitor(path, args, csv);

  try {
    const result = await run();

    // PresentMon ends itself when its timer runs out. Ending the session from outside loses the presents it has not yet resolved, which for an app that presents once and then idles is all of them.
    await Promise.race([monitor.exited, Bun.sleep((Math.ceil(seconds) + 20) * 1000)]);

    const { pid, frequency } = identity(result);

    return { run: result, presents: parsePresents(readFileSync(csv, "utf8"), pid, frequency) };
  } finally {
    monitor.kill();
  }
}

export function captureLaunch(path: string, config: RunnerConfig, csv: string): Promise<Captured<LaunchResult>> {
  return capture(path, config.seconds + config.quietWaitSeconds, csv, () => runLaunch(config), (run) => ({ pid: run.pid, frequency: run.qpcFrequency }));
}

export function capturePresents(path: string, config: RunnerConfig, csv: string): Promise<Captured<SteadyResult>> {
  const total = config.settleSeconds + config.idleSeconds + config.quietWaitSeconds + 10;

  return capture(path, total, csv, () => runSteady(config), (run) => ({ pid: run.pid ?? -1, frequency: run.qpcFrequency ?? 1 }));
}

function column(header: readonly string[], ...names: readonly string[]): number {
  return header.findIndex((name) => names.includes(name));
}

function toNumber(field: string | undefined): number | null {
  const value = Number(field);

  return field === undefined || field === "" || field === "NA" || !Number.isFinite(value) ? null : value;
}

/**
 * One sample per present of `pid`. `qpc` is the CPU start of the present, from `--qpc_time`; `screenQpc` adds
 * the display latency PresentMon reports for presents that reached the screen, and is null for dropped ones.
 * Column names are looked up in the header, and a header without them fails loudly instead of guessing.
 */
export function parsePresents(csv: string, pid: number, frequency: number): PresentSample[] {
  const [headerLine, ...lines] = csv.split(/\r?\n/u).filter((line) => line !== "");

  if (headerLine === undefined) return [];
  const header = headerLine.split(",");
  const process = column(header, "ProcessID");
  const start = column(header, "CPUStartQPC", "QPCTime");
  const latency = column(header, "DisplayLatency", "MsUntilDisplayed");

  if (process < 0 || start < 0) throw new Error(`PresentMon CSV lacks ProcessID/CPUStartQPC: ${headerLine}`);
  const samples: PresentSample[] = [];

  for (const line of lines) {
    const fields = line.split(",");
    const qpc = toNumber(fields[start]);

    if (Number(fields[process]) !== pid || qpc === null) continue;
    const delay = latency < 0 ? null : toNumber(fields[latency]);

    samples.push({ qpc, screenQpc: delay === null ? null : qpc + (delay / 1000) * frequency });
  }

  return samples.sort((a, b) => a.qpc - b.qpc);
}
