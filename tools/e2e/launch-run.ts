import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

import { until } from "./dev-harness.ts";
import { binary } from "./js.ts";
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
let count = 0;

/** A program of ours that the system lists as an app. */
export class Probe {
  readonly name: string;
  /** Holds the program, and what it writes. */
  readonly folder: string;
  /** What makes it an app: the Start menu entry, or the bundle. */
  readonly entry: string;

  private constructor(name: string, folder: string, entry: string) {
    this.name = name;
    this.folder = folder;
    this.entry = entry;
    installedByUs.add(entry);
  }

  /** `target` replaces the program a Start menu entry names (Windows). */
  static async install(backend: Backend, target?: string): Promise<Probe> {
    count += 1;
    const name = `Scx Probe ${process.pid}-${count}`;

    return WINDOWS ? Probe.onWindows(backend, name, target) : Probe.onMac(backend, name);
  }

  private static async onWindows(backend: Backend, name: string, target: string | undefined): Promise<Probe> {
    const folder = labFolder(`probe ${process.pid}-${count}`);
    const program = join(folder, `scx-probe-${process.pid}-${count}.exe`);
    const entry = join(START_MENU, `${name}.lnk`);

    copyFileSync(binary("scx-launch-probe", backend), program);
    const probe = new Probe(name, folder, entry);

    await powershell(`$link = (New-Object -ComObject WScript.Shell).CreateShortcut(${quoted(entry)}); $link.TargetPath = ${quoted(target ?? program)}; $link.Save()`);

    return probe;
  }

  private static async onMac(backend: Backend, name: string): Promise<Probe> {
    const entry = join(USER_APPS, `${name}.app`);
    const folder = makeBundle(entry, name);

    copyFileSync(binary("scx-launch-probe", backend), join(folder, "probe"));
    chmodSync(join(folder, "probe"), 0o755);

    return new Probe(name, folder, entry);
  }

  get program(): string {
    return WINDOWS ? join(this.folder, `${basename(this.folder).replace("probe ", "scx-probe-")}.exe`) : join(this.folder, "probe");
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
    if (!WINDOWS) return;
    await until(`${this.name} in the Start menu`, async () => ((await startApps()).some((app) => app.name === this.name) ? true : undefined), 60_000, 500);
  }

  remove(): void {
    rmSync(this.entry, { recursive: true, force: true });
    installedByUs.delete(this.entry);
  }
}

/** Makes the folders of a bundle and gives the one for its program. */
export function makeBundle(path: string, name: string, info?: string): string {
  const folder = join(path, "Contents", "MacOS");

  mkdirSync(folder, { recursive: true });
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

  return folder;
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
