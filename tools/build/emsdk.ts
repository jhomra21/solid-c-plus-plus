import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Environment } from "./msvc.ts";

/**
 * Installs the pinned Emscripten SDK the way the rest of tools/build installs tools: the version and
 * the SHA-256 of the emsdk archive are in deps.lock.json (entry "emsdk"), the SDK goes under build/
 * (ignored by git), and nothing outside the repository is touched. The WASM preset uses it; the native
 * presets never run this file.
 *
 * Ways the install can fail, each with its own message:
 *  1. the lock file has no emsdk entry, or the entry lacks version, url or sha256.
 *  2. the download fails (network, 404).
 *  3. the archive does not match its SHA-256 (nothing is unpacked).
 *  4. tar is missing or cannot unpack the archive.
 *  5. "emsdk install" or "emsdk activate" fails (network, disk): the directory is removed, so the next
 *     run starts clean instead of trusting a half-installed SDK.
 *  6. a directory from an older pin is still there: the marker file names the pin it was made for, and
 *     a different one reinstalls.
 *  7. construct_env prints nothing parseable: no emcc on PATH, so the build would use the wrong compiler.
 */

export const EMSDK_DIRECTORY = resolve("build", "emsdk");
const MARKER = ".scx-emsdk-pin";
const LOCK = "deps.lock.json";

type Pin = { readonly version: string; readonly url: string; readonly sha256: string };

type LockEntry = { readonly version?: string; readonly url?: string; readonly sha256?: string };

function field(entry: LockEntry, name: keyof LockEntry): string {
  const value = entry[name];

  if (value === undefined || value === "") throw new Error(`${LOCK}: the emsdk entry has no "${name}"`);

  return value;
}

export function readPin(lockPath = LOCK): Pin {
  const lock: { dependencies?: { emsdk?: LockEntry } } = JSON.parse(readFileSync(lockPath, "utf8"));
  const entry = lock.dependencies?.emsdk;

  if (entry === undefined) throw new Error(`${LOCK} has no "emsdk" dependency`);

  return { version: field(entry, "version"), url: field(entry, "url"), sha256: field(entry, "sha256") };
}

async function run(command: readonly string[], cwd: string, environment: Environment): Promise<void> {
  const child = Bun.spawn([...command], { cwd, env: environment, stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;

  if (code !== 0) throw new Error(`${command.join(" ")} failed with exit code ${code}`);
}

async function download(pin: Pin, file: string): Promise<void> {
  const response = await fetch(pin.url);

  if (!response.ok) throw new Error(`download of ${pin.url} failed: ${response.status} ${response.statusText}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");

  if (actual !== pin.sha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for ${pin.url}\n  expected ${pin.sha256}\n  actual   ${actual}\nNothing was unpacked. Fix ${LOCK} only if you have verified the new file.`);
  }

  writeFileSync(file, bytes);
}

function emsdkCommand(): readonly string[] {
  return process.platform === "win32" ? [join(EMSDK_DIRECTORY, "emsdk.bat")] : [join(EMSDK_DIRECTORY, "emsdk")];
}

function installedFor(pin: Pin): boolean {
  const marker = join(EMSDK_DIRECTORY, MARKER);

  return existsSync(marker) && readFileSync(marker, "utf8").trim() === `${pin.version} ${pin.sha256}`;
}

async function install(pin: Pin, environment: Environment): Promise<void> {
  rmSync(EMSDK_DIRECTORY, { recursive: true, force: true });
  mkdirSync(EMSDK_DIRECTORY, { recursive: true });
  const archive = join(EMSDK_DIRECTORY, "..", `emsdk-${pin.version}.tar.gz`);

  try {
    await download(pin, archive);
    await run(["tar", "-xzf", archive, "--strip-components=1", "-C", EMSDK_DIRECTORY], ".", environment);
    await run([...emsdkCommand(), "install", pin.version], EMSDK_DIRECTORY, environment);
    await run([...emsdkCommand(), "activate", pin.version], EMSDK_DIRECTORY, environment);
  } catch (error) {
    rmSync(EMSDK_DIRECTORY, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(archive, { force: true });
  }

  writeFileSync(join(EMSDK_DIRECTORY, MARKER), `${pin.version} ${pin.sha256}\n`);
}

/** Installs the pinned SDK when this checkout does not have it yet. */
export async function ensureEmsdk(environment: Environment): Promise<void> {
  const pin = readPin();

  if (installedFor(pin)) return;
  console.log(`installing Emscripten ${pin.version} into ${EMSDK_DIRECTORY}`);
  await install(pin, environment);
}

/** NAME = value lines (Windows) and export NAME="value" lines (POSIX) that construct_env prints. */
export function parseConstructedEnvironment(output: string, base: Environment): Environment {
  const environment: Environment = { ...base };
  let found = 0;

  for (const line of output.split(/\r?\n/u)) {
    const windows = /^([A-Za-z_][A-Za-z0-9_]*) = (.*)$/u.exec(line);
    const posix = /^export ([A-Za-z_][A-Za-z0-9_]*)="?(.*?)"?;?$/u.exec(line);
    const match = windows ?? posix;

    if (match?.[1] === undefined || match[2] === undefined) continue;
    const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === match[1]?.toLowerCase());

    environment[pathKey ?? match[1]] = match[2].replaceAll("$PATH", environment[pathKey ?? "PATH"] ?? "");
    found += 1;
  }

  if (found === 0) throw new Error("emsdk construct_env printed no environment variables");

  return environment;
}

/** The environment that puts the pinned emcc, node and python first. */
export async function emscriptenEnvironment(base: Environment): Promise<Environment> {
  await ensureEmsdk(base);
  const child = Bun.spawn([...emsdkCommand(), "construct_env"], { cwd: EMSDK_DIRECTORY, env: base, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error(`emsdk construct_env failed with exit code ${code}`);

  // emsdk.bat prints the variables on stderr, emsdk.py on stdout (as export lines).
  return parseConstructedEnvironment(`${out}\n${err}`, base);
}
