import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { BenchOptions, GuardReport, ModuleInfo, SteadyResult } from "./types.ts";

const DEBUG_PATH = /[\\/]debug[\\/]|[-_]debug[\\/]|asan/iu;

/** Refuses a build that looks like debug: a debug folder, a debug preset name, an MSVC incremental-link file, or a profile named debug. */
export function debugBuildProblem(options: BenchOptions): string | null {
  if (options.allowDebug) return null;
  const exe = resolve(options.exe);

  if (/debug/iu.test(options.profile)) return `--profile "${options.profile}" names a debug build`;

  if (DEBUG_PATH.test(exe)) return `${exe} is under a debug or asan folder`;

  if (exe.endsWith(".exe") && existsSync(exe.replace(/\.exe$/iu, ".ilk"))) return `${exe} has an .ilk file next to it: an incremental MSVC debug link`;

  return null;
}

/** Client size in points from the window's pixel size and its DPI (96 is 100%). */
export function logicalClient(line: string): { readonly width: number; readonly height: number; readonly dpi: number } | null {
  const [width, height, , , dpi] = line.split("|").map(Number);

  if (width === undefined || height === undefined || dpi === undefined || !(dpi > 0)) return null;

  return { width: Math.round((width * 96) / dpi), height: Math.round((height * 96) / dpi), dpi };
}

export function windowGuards(first: SteadyResult, expected: string): GuardReport {
  const guards: string[] = [];
  const warnings: string[] = [];
  // A visible window with no client area is an IME or message window, not the app's.
  const lines = (first.windows ?? []).filter((line) => !line.startsWith("0|"));
  const size = lines.length === 1 && lines[0] !== undefined ? logicalClient(lines[0]) : null;

  if (size === null) {
    warnings.push(`GUARD FAILED: expected one visible top-level window, found ${lines.length}: ${lines.join(" ; ")}`);

    return { guards, warnings, size: "unknown", dpi: 0 };
  }

  const text = `${size.width}x${size.height}`;

  guards.push(`one visible window, client ${text} points at ${size.dpi} dpi (${size.dpi / 96}x scale)`);

  if (expected !== "" && expected !== text) warnings.push(`GUARD FAILED: window is ${text} points, expected ${expected}`);

  if (expected !== "" && expected === text) guards.push(`window size matches the expected ${expected}`);

  return { guards, warnings, size: text, dpi: size.dpi };
}

function loadedFrom(modules: readonly ModuleInfo[], systemRoots: readonly string[]): ModuleInfo[] {
  return modules.filter((module) => systemRoots.every((root) => !module.path.toLowerCase().startsWith(root.toLowerCase())));
}

/** A DLL shipped beside the exe but loaded from the system folder means the shipped copy is dead weight, or the system's is what runs. */
export function shadowedDlls(exe: string, modules: readonly ModuleInfo[], systemRoots: readonly string[]): string[] {
  const folder = dirname(resolve(exe));
  const beside = existsSync(folder) ? readdirSync(folder).filter((name) => name.toLowerCase().endsWith(".dll")) : [];
  const outside = new Set(loadedFrom(modules, systemRoots).map((module) => basename(module.path).toLowerCase()));

  return beside.filter((name) => !outside.has(name.toLowerCase()) && modules.some((module) => basename(module.path).toLowerCase() === name.toLowerCase())).map((name) => `${name} ships beside the exe but the loaded copy is the system's`);
}

export function strayModules(exe: string, modules: readonly ModuleInfo[], systemRoots: readonly string[]): string[] {
  const folder = dirname(resolve(exe)).toLowerCase();

  return loadedFrom(modules, systemRoots)
    .filter((module) => !module.path.toLowerCase().startsWith(folder))
    .map((module) => `${module.path} is neither beside the exe nor in the OS folder (counted as shipped, check it)`);
}

export function joinPath(...parts: readonly string[]): string {
  return join(...parts);
}
