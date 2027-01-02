import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BundleSink } from "../../packages/cli/src/sink.ts";
import { binary } from "./js.ts";
import { endProcess } from "./process.ts";

import type { Backend } from "./js.ts";

/** Shared by dev.test.ts: runs `scx dev` (the CLI and the host it starts) or the host alone, and reads what they leave. */

export const ROOT = join("artifacts", "e2e", "dev");
export const CLI = join("packages", "cli", "src", "main.ts");

/** What a case runs on: an engine and the preset its executables are in. */
export type Target = { readonly label: string; readonly backend: Backend };

/** The program of each, by process id. */
const hosts = new Map<number, string>();

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

/** The busiest processes and any scx-app or CLI left behind, as text for the log: what is running when the dev cases end (macOS, Linux). */
export function processReport(): string {
  if (process.platform === "win32") return "";
  const listed = Bun.spawnSync(["ps", "-axo", "pid=,pcpu=,etime=,command="]);
  const lines = listed.stdout.toString().split("\n").filter((line) => line.trim() !== "");
  const busy = lines.map((line) => line.trim()).sort((a, b) => Number(b.split(/\s+/u)[1]) - Number(a.split(/\s+/u)[1]));
  const ours = lines.filter((line) => /scx-app|packages\/cli\/src\/main\.ts/u.test(line) && !line.includes(" ps "));

  return `busiest:\n${busy.slice(0, 8).map((line) => line.slice(0, 200)).join("\n")}\nours left running: ${ours.length}\n${ours.join("\n")}`;
}

/** Ends every host a case started and did not end (a failed case): the suite leaves no process behind. */
export function killStrays(): number[] {
  return [...hosts].flatMap(([pid, program]) => (endProcess(pid, program) ? [pid] : []));
}

/** Waits for a host that was asked to end, then forgets it: a process id can be handed to another program later. */
async function forget(pid: number): Promise<void> {
  await until("the host to end", () => (pidAlive(pid) ? undefined : true), 15_000).catch(() => false);

  if (!pidAlive(pid)) hosts.delete(pid);
}

export async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, limitMs = 30_000, stepMs = 25): Promise<T> {
  const start = performance.now();

  while (performance.now() - start < limitMs) {
    const value = await read();

    if (value !== undefined) return value;
    await Bun.sleep(stepMs);
  }

  throw new Error(`timed out after ${limitMs} ms waiting for ${what}`);
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export type TraceEntry = {
  readonly type: string;
  readonly t?: number;
  readonly status?: string;
  readonly loadMs?: number;
  readonly sinceWriteMs?: number;
  readonly saved?: number;
  readonly restored?: number;
  readonly cause?: string;
  readonly drawn?: boolean;
  readonly damage?: readonly number[] | null;
  readonly w?: number;
  readonly h?: number;
  readonly scale?: number;
};

export function readTrace(path: string): TraceEntry[] {
  let text = "";

  try {
    text = readFileSync(path, "utf8");
  } catch {
    // Not written yet: the host makes the file when it starts.
    return [];
  }

  // SAFETY: the trace file is the host's own lines, one JSON object per line (engine/scx/src/trace.cc, windowed_run.cc).
  return text.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as TraceEntry);
}

/** The app every case edits: a box with one label. `tail` is code that runs after render. */
export function labelApp(label: string, tail = ""): string {
  return `import { render } from "@scx/solid";

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699", padding: 20 }}>
    <text key="label" style={{ fontSize: 24, textColor: "#ffffff" }}>${label}</text>
  </view>
));
${tail}
`;
}

export function freshDirectory(target: Target, name: string): string {
  const directory = join(ROOT, target.label, name);

  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });

  return directory;
}

type Extra = {
  /** Another host than scx-app. */
  readonly program?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly title?: string;
  /** More files to write next to the entry before it starts (modules the entry imports). */
  readonly files?: Readonly<Record<string, string>>;
};

/** What both ways of running have in common: the files they write, what they print, and what they say about the app. */
abstract class Run {
  readonly directory: string;
  readonly trace: string;
  readonly snaps: string;
  out = "";
  err = "";
  pid = 0;
  protected exitedCode: number | undefined;
  protected process: ReturnType<typeof Bun.spawn> | undefined;

  constructor(directory: string) {
    this.directory = directory;
    this.trace = join(directory, "trace.jsonl");
    this.snaps = join(directory, "snaps");
  }

  protected hostArguments(extra: Extra): string[] {
    return ["--trace", this.trace, "--log-frames", "--dev-snaps", this.snaps, ...(extra.title === undefined ? [] : ["--title", extra.title]), ...(extra.args ?? [])];
  }

  protected listen(child: Bun.Subprocess<"ignore", "pipe", "pipe">): void {
    this.process = child;
    void (async () => {
      for await (const chunk of child.stdout) this.out += new TextDecoder().decode(chunk);
    })();

    void (async () => {
      for await (const chunk of child.stderr) this.err += new TextDecoder().decode(chunk);
    })();

    void child.exited.then((code) => {
      this.exitedCode = code;
    });
  }

  protected adopt(pid: number, program: string): void {
    this.pid = pid;
    hosts.set(pid, program);
  }

  /** The `reload` lines the host traced, in order. */
  reloadLines(): TraceEntry[] {
    return readTrace(this.trace).filter((line) => line.type === "reload");
  }

  reloads(): number {
    return this.reloadLines().filter((line) => line.status === "reloaded").length;
  }

  kept(): number {
    return this.reloadLines().filter((line) => line.status === "kept").length;
  }

  presented(): TraceEntry[] {
    return readTrace(this.trace).filter((line) => line.type === "reload_presented");
  }

  /** The tree the host wrote for the newest frame it presented after a reload (or its first frame). */
  latestTree(): string {
    if (!existsSync(this.snaps)) return "";
    const numbers = readdirSync(this.snaps).flatMap((name) => /^reload-(\d+)\.tree\.json$/u.exec(name)?.[1] ?? []).map(Number);
    const newest = numbers.length === 0 ? "first" : `reload-${Math.max(...numbers)}`;
    const path = join(this.snaps, `${newest}.tree.json`);

    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }

  showing(label: string): boolean {
    return this.latestTree().includes(`"${label}"`);
  }

  errorLines(): string[] {
    return this.err.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));
  }

  consoleCount(text: string): number {
    return this.err.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"console"') && line.includes(`"text":"${text}"`)).length;
  }

  /** Frame lines the host printed (--log-frames), with the wall-clock time each was drawn. */
  frameTimes(): number[] {
    return this.out.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"frame"')).map((line) => Number((/"t":(\d+)/u.exec(line))?.[1]));
  }

  alive(): boolean {
    return pidAlive(this.pid);
  }

  async untilReloads(count: number, limitMs = 30_000): Promise<void> {
    await until(`reload ${count}`, () => (this.reloads() >= count ? true : undefined), limitMs);
  }

  async untilShowing(label: string, limitMs = 30_000): Promise<void> {
    await until(`the label ${label} on screen`, () => (this.showing(label) ? true : undefined), limitMs);
  }

  async untilFirstFrame(): Promise<void> {
    await until("the first frame", () => (readTrace(this.trace).some((line) => line.type === "frame" && line.drawn === true) ? true : undefined), 60_000);
  }

  /** Writes the output the case saw next to its trace, as the artifact. */
  keepLogs(): void {
    writeFileSync(join(this.directory, "stdout.log"), this.out);
    writeFileSync(join(this.directory, "stderr.log"), this.err);
  }

  abstract stop(): Promise<void>;
}

function hostPath(target: Target, extra: Extra): string {
  return binary(extra.program ?? "scx-app", target.backend);
}

function environment(extra: Extra) {
  return { ...process.env, SCX_DAMAGE_CHECK: "1", ...extra.env };
}

/** The host alone, with a bundle the test writes the way the CLI does (the CLI's own writer). */
export class HostRun extends Run {
  readonly sink: BundleSink;

  private constructor(directory: string) {
    super(directory);
    this.sink = new BundleSink(join(directory, "bundle", "app.js"));
  }

  static async start(target: Target, name: string, script: string, extra: Extra = {}): Promise<HostRun> {
    const run = new HostRun(freshDirectory(target, name));

    mkdirSync(join(run.directory, "bundle"), { recursive: true });
    await run.sink.write(new TextEncoder().encode(script));

    const child = Bun.spawn([hostPath(target, extra), "--bundle", run.sink.path, "--dev", "--dev-parent", String(process.pid), ...run.hostArguments(extra)], { stdout: "pipe", stderr: "pipe", env: environment(extra) });

    run.adopt(child.pid, hostPath(target, extra));
    run.listen(child);

    return run;
  }

  async stop(): Promise<void> {
    this.process?.kill();
    await this.process?.exited;
    await forget(this.pid);
    this.keepLogs();
  }
}

/** `scx dev` as a user runs it: the CLI starts the host, and the test edits the entry. */
export class CliRun extends Run {
  readonly entry: string;

  private constructor(directory: string) {
    super(directory);
    // In a folder of its own: the CLI watches the entry's folder, and the host's snapshots and the bundle are not source.
    this.entry = join(directory, "src", "app.tsx");
  }

  static async start(target: Target, name: string, source: string, extra: Extra = {}): Promise<CliRun> {
    const run = new CliRun(freshDirectory(target, name));

    mkdirSync(join(run.directory, "src"), { recursive: true });
    writeFileSync(run.entry, source);

    for (const [name, text] of Object.entries(extra.files ?? {})) writeFileSync(join(run.directory, "src", name), text);
    await run.launch(target, extra);

    return run;
  }

  private async launch(target: Target, extra: Extra): Promise<void> {
    const command = [process.execPath, CLI, "dev", this.entry, "--host", hostPath(target, extra), "--dir", join(this.directory, "bundle"), "--", ...this.hostArguments(extra)];
    const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", env: environment(extra) });

    this.listen(child);
    const pid = await until("the host's process id", () => /scx dev: host pid (\d+)/u.exec(this.out)?.[1], 60_000);

    this.adopt(Number(pid), hostPath(target, extra));
  }

  cliPid(): number {
    return this.process?.pid ?? 0;
  }

  cliAlive(): boolean {
    return pidAlive(this.cliPid());
  }

  /** Saves the entry by writing it in place. */
  saveWrite(source: string): void {
    writeFileSync(this.entry, source);
  }

  /** Saves the entry the way many editors do: write a temp file next to it, then move it over. */
  saveRename(source: string): void {
    const temp = join(this.directory, "src", `.app.tsx.swp-${Math.random().toString(36).slice(2)}`);

    writeFileSync(temp, source);
    renameSync(temp, this.entry);
  }

  /** Ends the CLI the hard way (no cleanup runs), then waits for the host to follow. Returns whether it did. */
  async killCli(limitMs = 5000): Promise<boolean> {
    this.process?.kill();
    await this.process?.exited;

    try {
      await until("the host to exit", () => (pidAlive(this.pid) ? undefined : true), limitMs);

      return true;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    if (this.cliAlive()) await this.killCli();

    endProcess(this.pid, hosts.get(this.pid) ?? "");
    await forget(this.pid);
    this.keepLogs();
  }
}

/** Private working set of a process (Windows) or its footprint (macOS), in bytes: the counter each platform's tools show. */
export async function privateBytes(pid: number): Promise<number> {
  if (process.platform === "darwin") {
    const { readRusage } = await import("../bench/darwin/rusage.ts");

    return readRusage(pid)?.footprintBytes ?? 0;
  }

  const query = `(Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter 'IDProcess = ${pid}').WorkingSetPrivate`;
  const child = Bun.spawn(["powershell", "-NoProfile", "-Command", query], { stdout: "pipe", stderr: "pipe" });
  const text = await child.stdout.text();

  await child.exited;

  return Number(text.trim());
}

/** One row of vmmap's region table, sizes in bytes. */
export type VmmapRegion = { readonly name: string; readonly dirty: number; readonly swapped: number };

/** The footprint and the graphics-owned regions out of one `vmmap --summary`, and the memory of every other region (the gated number). */
export type VmmapReading = { readonly text: string; readonly footprint: number; readonly graphics: number; readonly graphicsRegions: readonly VmmapRegion[]; readonly gated: number };

const GRAPHICS_REGION = /\(graphics\)|IOAccelerator|IOSurface/u;
const SIZE_UNITS = new Map([["", 1], ["K", 1024], ["M", 1024 ** 2], ["G", 1024 ** 3], ["T", 1024 ** 4]]);
const REGION_ROW = /^(\S.*?)\s{2,}((?:\S+\s+){6}\S+)\s+\d+(?:\s|$)/u;

function vmmapBytes(token: string): number {
  const match = /^(\d+(?:\.\d+)?)([KMGT]?)$/u.exec(token);

  if (match === null) throw new Error(`vmmap printed a size this test cannot read: "${token}"`);

  return Number(match[1]) * (SIZE_UNITS.get(match[2] ?? "") ?? 1);
}

/** The rows of the region table (VIRTUAL RESIDENT DIRTY SWAPPED VOLATILE NONVOL EMPTY, then the count); the MALLOC ZONE table is not read. */
function vmmapRegions(text: string): VmmapRegion[] {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("REGION TYPE"));
  const end = lines.findIndex((line, index) => index > start && line.startsWith("TOTAL"));

  if (start < 0 || end < 0) throw new Error("vmmap --summary has no REGION TYPE table to read");

  return lines.slice(start + 2, end).flatMap((line) => {
    const row = REGION_ROW.exec(line);
    const sizes = row?.[2]?.split(/\s+/u).map(vmmapBytes);

    return row?.[1] === undefined || sizes === undefined ? [] : [{ name: row[1], dirty: sizes[2] ?? 0, swapped: sizes[3] ?? 0 }];
  });
}

/** Parses `vmmap --summary` text. Throws, naming what is missing, when the output is not in the shape the gate needs. */
export function parseVmmap(text: string): VmmapReading {
  const footprintToken = /^Physical footprint:\s+(\S+)/mu.exec(text)?.[1];

  if (footprintToken === undefined) throw new Error("vmmap --summary printed no \"Physical footprint:\" line");
  const footprint = vmmapBytes(footprintToken);
  const regions = vmmapRegions(text);
  const graphicsRegions = regions.filter((region) => GRAPHICS_REGION.test(region.name));
  const owned = (list: readonly VmmapRegion[]): number => list.reduce((sum, region) => sum + region.dirty + region.swapped, 0);
  const graphics = owned(graphicsRegions);

  // The footprint always holds the ~186 MB "owned unmapped (graphics)" region, but that row's DIRTY flips between 2 MB and 186 MB, and
  // when it reads 2 MB the footprint is 184 MB above the table's TOTAL. Footprint minus the graphics rows' DIRTY would then keep the
  // graphics in. The other rows' DIRTY plus SWAPPED is the footprint without them in both states (it equals footprint minus graphics
  // when the rows add up to the footprint).
  return { text, footprint, graphics, graphicsRegions, gated: owned(regions) - graphics };
}

/** Runs vmmap on a live process (macOS). A missing vmmap or an unreadable summary fails the test with a message that says so. */
export async function readVmmap(pid: number): Promise<VmmapReading> {
  if (Bun.which("vmmap") === null) throw new Error("vmmap is not installed, so the macOS memory gate cannot be measured");
  const child = Bun.spawn(["vmmap", "--summary", String(pid)], { stdout: "pipe", stderr: "pipe" });
  const [text, errors] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (child.exitCode !== 0) throw new Error(`vmmap --summary ${pid} exited ${child.exitCode}: ${errors.trim()}`);

  return parseVmmap(text);
}

const windows = process.platform === "win32" ? dlopen("user32.dll", {
  FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  ShowWindowAsync: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
}) : undefined;

const WM_CLOSE = 0x0010;
const SW_HIDE = 0;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;

/** Whether this machine can post a press to a window (Windows only; macOS has no harness here, as in pointer-window.test.ts). */
export const CAN_POINT = windows !== undefined;

async function windowTitled(title: string): Promise<bigint> {
  const text = Buffer.from(`${title}\0`, "utf16le");

  return until(`the window ${title}`, () => {
    const found = windows?.symbols.FindWindowW(null, ptr(text)) ?? 0n;

    return found === 0n ? undefined : found;
  });
}

/** What the close button of the window with this title does (Windows only, as CAN_POINT says). */
export async function closeWindow(title: string): Promise<void> {
  windows?.symbols.PostMessageW(await windowTitled(title), WM_CLOSE, 0n, 0n);
}

/** Hides the window with this title and waits until it is (Windows only, as CAN_POINT says). */
export async function hideWindow(title: string): Promise<void> {
  const window = await windowTitled(title);

  windows?.symbols.ShowWindowAsync(window, SW_HIDE);
  await until("the window to hide", () => (windows?.symbols.IsWindowVisible(window) === 0 ? true : undefined));
}

/** Posts a left button press or release at a pixel of the client area of the window with this title. */
export async function post(title: string, kind: "down" | "up", x: number, y: number): Promise<void> {
  windows?.symbols.SetThreadDpiAwarenessContext(-4n);
  const window = await windowTitled(title);
  const message = kind === "down" ? WM_LBUTTONDOWN : WM_LBUTTONUP;

  windows?.symbols.PostMessageW(window, message, kind === "down" ? 1n : 0n, BigInt(x | (y << 16)));
}
