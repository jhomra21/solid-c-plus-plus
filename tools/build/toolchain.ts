import { existsSync } from "node:fs";

import { lookup, msvcEnvironment } from "./msvc.ts";

import type { Environment } from "./msvc.ts";

const MIN_CMAKE = [4, 4] as const;
const WINDOWS_CMAKE = "C:\\Program Files\\CMake\\bin\\cmake.exe";

/** Reads "cmake version X.Y.Z" and compares it with the minimum. */
export function cmakeVersionOk(output: string): boolean {
  const match = /cmake version (\d+)\.(\d+)/u.exec(output);

  if (match?.[1] === undefined || match[2] === undefined) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];

  return major > MIN_CMAKE[0] || (major === MIN_CMAKE[0] && minor >= MIN_CMAKE[1]);
}

async function versionOutput(cmake: string): Promise<string> {
  const child = Bun.spawn([cmake, "--version"], { stdout: "pipe", stderr: "pipe" });
  const out = await child.stdout.text();

  await child.exited;

  return out;
}

/** Candidates in order: SCX_CMAKE, PATH, then the Kitware install. The first one new enough wins. */
function cmakeCandidates(): string[] {
  const override = Bun.env["SCX_CMAKE"];
  const onPath = Bun.which("cmake");
  const kitware = process.platform === "win32" && existsSync(WINDOWS_CMAKE) ? WINDOWS_CMAKE : null;

  return [override, onPath, kitware].filter((path): path is string => path !== undefined && path !== null && path !== "");
}

export async function findCmake(): Promise<string> {
  const candidates = cmakeCandidates();

  for (const candidate of candidates) {
    if (cmakeVersionOk(await versionOutput(candidate))) return candidate;
  }

  const seen = candidates.length === 0 ? "none found" : candidates.join(", ");

  throw new Error(`CMake ${MIN_CMAKE.join(".")} or newer is required (seen: ${seen}). On Windows run: winget install Kitware.CMake. On macOS: brew install cmake.`);
}

/** The environment tools run in: the MSVC developer environment on Windows, the current one elsewhere. */
export async function hostEnvironment(): Promise<Environment> {
  if (process.platform === "win32") return msvcEnvironment();
  const environment: Environment = {};

  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[name] = value;
  }

  return environment;
}

export function requireNinja(environment: Environment): void {
  if (Bun.which("ninja", { PATH: lookup(environment, "PATH") ?? "" }) === null) {
    throw new Error("ninja was not found on PATH. Install Ninja: winget install Ninja-build.Ninja, or brew install ninja.");
  }
}
