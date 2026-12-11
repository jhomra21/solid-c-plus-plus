import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export type Environment = Record<string, string>;

const VSWHERE_ARGS = ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"];

async function textOf(command: readonly string[], cwd?: string): Promise<{ readonly code: number; readonly out: string }> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe", cwd });
  const out = await child.stdout.text();

  return { code: await child.exited, out };
}

function vswherePath(): string {
  const base = Bun.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

  return join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe");
}

/** Path of vcvars64.bat from the newest Visual Studio with the C++ x64 tools. */
export async function findVcvars64(): Promise<string> {
  const vswhere = vswherePath();

  if (!existsSync(vswhere)) throw new Error(`vswhere.exe not found at ${vswhere}. Install Visual Studio Build Tools with the C++ workload (D-27).`);
  const { out } = await textOf([vswhere, ...VSWHERE_ARGS]);
  const installation = out.trim();

  if (installation === "") throw new Error("vswhere found no Visual Studio with the MSVC x64 tools. Install the C++ workload (D-27).");
  const vcvars = join(installation, "VC", "Auxiliary", "Build", "vcvars64.bat");

  if (!existsSync(vcvars)) throw new Error(`${vcvars} does not exist.`);

  return vcvars;
}

/** Parses the output of `set`: NAME=value lines. */
export function parseEnvironment(output: string): Environment {
  const pairs = output
    .split(/\r?\n/u)
    .map((line): [string, string] => [line.slice(0, Math.max(line.indexOf("="), 0)), line.slice(line.indexOf("=") + 1)])
    .filter(([name]) => name !== "");

  return Object.fromEntries(pairs);
}

let cached: Promise<Environment> | null = null;

async function loadMsvcEnvironment(): Promise<Environment> {
  const vcvars = await findVcvars64();
  // The script runs from its own directory so the command line holds no quoted path, which Bun and cmd would escape differently.
  const { code, out } = await textOf(["cmd", "/c", `.\\${basename(vcvars)} >nul && set`], dirname(vcvars));

  if (code !== 0) throw new Error(`${vcvars} failed with exit code ${code}.`);
  const environment = parseEnvironment(out);

  if (environment["INCLUDE"] === undefined) throw new Error(`${vcvars} did not set INCLUDE.`);

  return environment;
}

/** The environment after vcvars64.bat, captured once per process. */
export function msvcEnvironment(): Promise<Environment> {
  cached ??= loadMsvcEnvironment();

  return cached;
}

/** The variable's value regardless of case, since Windows environments are case-insensitive. */
export function lookup(environment: Environment, name: string): string | undefined {
  const key = Object.keys(environment).find((candidate) => candidate.toLowerCase() === name.toLowerCase());

  return key === undefined ? undefined : environment[key];
}
