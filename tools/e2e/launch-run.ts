import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { until } from "./dev-harness.ts";
import { binary } from "./js.ts";
import { endProcess, runs } from "./process.ts";
import { LabRun } from "./services-run.ts";

import type { App } from "../../apps/scx-launch/app/services.ts";
import type { JsonValue } from "../../packages/solid/src/service.ts";
import type { Step } from "./fixtures/services/launch.tsx";
import type { Backend } from "./js.ts";

/** Runs the launcher's services in scx-launch-services-lab, and puts programs of our own where the system finds them. */

export const ROOT = join("artifacts", "e2e", "launch-services");
export const WINDOWS = process.platform === "win32";

/** How one call of a step ended. */
export type End = { readonly value?: JsonValue; readonly code?: string; readonly message?: string; readonly ms?: number };

export type Options = {
  /** What lab.json says: see lab_apps.h. Without one the apps are the computer's own. */
  readonly plan?: JsonValue;
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
  /** The lab's folder. Default: one of its own. */
  readonly folder?: string;
};

export function labFolder(label: string): string {
  const folder = resolve(ROOT, "labs", label);

  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });

  return folder;
}

/** Starts a window that does the steps. */
export async function startLab(backend: Backend, label: string, steps: readonly Step[], options: Options = {}): Promise<LabRun> {
  const folder = options.folder ?? labFolder(`${backend.name}-${label}`);

  if (options.plan !== undefined) writeFileSync(join(folder, "lab.json"), JSON.stringify(options.plan));

  return LabRun.start(ROOT, backend, "launch", {
    label,
    program: "scx-launch-services-lab",
    before: `globalThis.scxSteps = ${JSON.stringify(steps)};\n`,
    env: { SCX_LAUNCH_LAB: folder, ...options.env },
    args: options.args ?? [],
  });
}

export async function endsOf(run: LabRun): Promise<readonly End[]> {
  // SAFETY: the fixture reports one End for each step (launch.tsx).
  return JSON.parse(await run.until("ends", 80_000)) as readonly End[];
}

/** Does the steps in one window, and gives how each ended. */
export async function steps(backend: Backend, label: string, list: readonly Step[], options: Options = {}): Promise<readonly End[]> {
  const run = await startLab(backend, label, list, options);

  try {
    return await endsOf(run);
  } finally {
    await run.stop();
  }
}

export function appsOf(end: End | undefined): readonly App[] {
  if (end?.value === undefined) throw new Error(`no list: ${JSON.stringify(end)}`);

  // SAFETY: the value of a list step is what apps.list() gave.
  return end.value as readonly App[];
}

export async function powershell(script: string): Promise<string> {
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error(`powershell exited ${code}: ${err}`);

  return out.trim();
}

const START_MENU = join(process.env["APPDATA"] ?? "", "Microsoft", "Windows", "Start Menu", "Programs");
const USER_APPS = join(homedir(), "Applications");
const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const installedByUs = new Set<string>();

/** Another program behind a Start menu entry (Windows), or a second entry with the name of a first one. */
export type ProbeOptions = { readonly target?: string | undefined; readonly twinOf?: Probe };

/** The process id in the name of the file that a probe leaves. */
const startIn = (name: string): readonly number[] => /^opened-(\d+)\.txt$/u.exec(name)?.slice(1).map(Number) ?? [];

/** The one entry of that name, or undefined. Two are an error: one of them would not be ours. */
function only<T extends { readonly name: string }>(entries: readonly T[], name: string): T | undefined {
  const [first, ...more] = entries.filter((entry) => entry.name === name);

  if (more.length > 0) throw new Error(`${more.length + 1} apps are named ${name}`);

  return first;
}

type Parts = { readonly name: string; readonly folder: string; readonly entry: string; readonly program: string; /** What to delete at the end, when it is more than the entry. */ readonly made?: string | undefined };

/** A program of ours that the system lists as an app. */
export class Probe {
  readonly name: string;
  /** Holds the program, and what it writes. */
  readonly folder: string;
  /** What makes it an app: the Start menu entry, or the bundle. */
  readonly entry: string;
  readonly program: string;
  private systemId: string | undefined;

  private readonly made: string;

  /** Comes before anything is made where the system looks, so a failure half way is cleaned up too. */
  private constructor({ name, folder, entry, program, made = entry }: Parts) {
    this.name = name;
    this.folder = folder;
    this.entry = entry;
    this.program = program;
    this.made = made;
    installedByUs.add(made);
  }

  /** The name is random, so no app of the computer's owner has it. */
  static async install(backend: Backend, options: ProbeOptions = {}): Promise<Probe> {
    const token = randomUUID();
    const name = options.twinOf?.name ?? `Scx Probe ${token}`;
    const top = WINDOWS ? START_MENU : USER_APPS;
    const made = options.twinOf === undefined ? undefined : join(top, `Scx Probe twin ${token}`);
    const entry = join(made ?? top, `${name}.${WINDOWS ? "lnk" : "app"}`);

    if (!WINDOWS) return Probe.onMac(backend, new Probe({ name, folder: programFolder(entry), entry, program: join(programFolder(entry), "probe"), made }));
    const folder = labFolder(`probe ${token}`);

    return Probe.onWindows(backend, new Probe({ name, folder, entry, program: join(folder, `scx-probe-${token}.exe`), made }), options.target);
  }

  private static async onWindows(backend: Backend, probe: Probe, target = probe.program): Promise<Probe> {
    copyFileSync(binary("scx-launch-probe", backend), probe.program);
    mkdirSync(probe.made === probe.entry ? START_MENU : probe.made, { recursive: true });
    await powershell(`$link = (New-Object -ComObject WScript.Shell).CreateShortcut(${quoted(probe.entry)}); $link.TargetPath = ${quoted(target)}; $link.Save()`);

    return probe;
  }

  private static async onMac(backend: Backend, probe: Probe): Promise<Probe> {
    makeBundle(probe.entry, probe.name);
    copyFileSync(binary("scx-launch-probe", backend), probe.program);
    chmodSync(probe.program, 0o755);

    return probe;
  }

  /** What the system calls it. listed() must have come first. */
  get id(): string {
    if (this.systemId === undefined) throw new Error(`${this.name}: nobody looked for its id`);

    return this.systemId;
  }

  /** This probe in the answer of a list. */
  in(end: End | undefined): App {
    const app = only(appsOf(end), this.name);

    if (app === undefined) throw new Error(`no app is named ${this.name}`);

    return app;
  }

  /** The processes of this probe that run now. */
  running(): readonly number[] {
    return readdirSync(this.folder).flatMap(startIn).filter((pid) => runs(pid, this.program));
  }

  /** Ends them. */
  async end(): Promise<void> {
    for (const pid of this.running()) endProcess(pid, this.program);
    await until(`the end of ${this.name}`, () => (this.running().length === 0 ? true : undefined));
  }

  /** The command line of each start so far. */
  starts(): readonly string[] {
    return readdirSync(this.folder)
      .filter((name) => name.startsWith("opened-"))
      .map((name) => readFileSync(join(this.folder, name), "utf8").trim())
      .filter((text) => text !== "");
  }

  async started(times = 1): Promise<readonly string[]> {
    return until(`${times} start(s) of ${this.name}`, () => (this.starts().length >= times ? this.starts() : undefined));
  }

  /** Waits until Windows lists it: the Start menu is read again some time after a change. */
  async listed(): Promise<void> {
    this.systemId = WINDOWS ? await until(`${this.name} in the Start menu`, async () => only(await startApps(), this.name)?.id, 60_000, 500) : realpathSync(this.entry);
  }

  remove(): void {
    rmSync(this.made, { recursive: true, force: true });
    installedByUs.delete(this.made);
  }
}

/** Where a bundle has its program. */
const programFolder = (bundle: string): string => join(bundle, "Contents", "MacOS");

/** Makes the folders of a bundle and its property list. */
export function makeBundle(path: string, name: string, info?: string): void {
  mkdirSync(programFolder(path), { recursive: true });
  writeFileSync(
    join(path, "Contents", "Info.plist"),
    info ??
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string>
<key>CFBundleIdentifier</key><string>dev.scx.probe.${name.replaceAll(/[^0-9a-z]+/giu, "-")}</string>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
  );
}

export function removeProbes(): void {
  for (const entry of installedByUs) rmSync(entry, { recursive: true, force: true });
  installedByUs.clear();
}

/** Everything of ours, from this run or an earlier one, that is still among the apps. */
export function probesLeft(): readonly string[] {
  const folder = WINDOWS ? START_MENU : USER_APPS;

  return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("Scx Probe")) : [];
}

type StartApp = { readonly name: string; readonly id: string };

/** What Windows itself says is in the Start menu. */
export async function startApps(): Promise<readonly StartApp[]> {
  const text = await powershell("ConvertTo-Json -Compress @(Get-StartApps | ForEach-Object { @{ name = $_.Name; id = $_.AppID } })");

  // SAFETY: the script makes this shape.
  return JSON.parse(text) as readonly StartApp[];
}
