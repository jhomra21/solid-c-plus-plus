import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { findCmake, hostEnvironment } from "./toolchain.ts";

/** What the scx_dependency tests share: a throwaway CMake project that calls it against a lock file, and the archives it downloads. */

const DEPS_MODULE = resolve(import.meta.dir, "..", "..", "cmake", "Deps.cmake").replaceAll("\\", "/");

export const REAL_LOCK = resolve(import.meta.dir, "..", "..", "deps.lock.json");

export type Result = { readonly code: number; readonly output: string };

export type Archive = { readonly url: string; readonly sha256: string; readonly path: string };

export type Extra = {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
};

async function run(command: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Result> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe", env: { ...(await hostEnvironment()), ...env } });
  const [out, err] = await Promise.all([child.stdout.text(), child.stderr.text()]);

  return { code: await child.exited, output: out + err };
}

/** Writes the project that asks for one dependency of a lock file. */
export function writeProbe(directory: string, dependency: string, lockPath: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "CMakeLists.txt"),
    `cmake_minimum_required(VERSION 3.28)\nproject(deps_probe NONE)\nset(SCX_DEPS_LOCK_FILE "${lockPath.replaceAll("\\", "/")}")\ninclude("${DEPS_MODULE}")\nscx_dependency(${dependency})\nmessage(STATUS "probe source dir: ${"$"}{scx_${dependency}_SOURCE_DIR}")\n`,
  );
}

export async function configureProbe(directory: string, extra: Extra = {}): Promise<Result> {
  return run([await findCmake(), "-G", "Ninja", "-S", directory, "-B", join(directory, "build"), ...(extra.args ?? [])], extra.env);
}

/** `cmake --build` alone, as `bun run build` runs it: it configures again only when a configure input changed. */
export async function buildProbe(directory: string): Promise<Result> {
  return run([await findCmake(), "--build", join(directory, "build")]);
}

/** The folder the project was given, from its own message. */
export function sourceDirectory(result: Result): string {
  const found = /probe source dir: (.+)/u.exec(result.output)?.[1]?.trim();

  if (found === undefined) throw new Error(`the configure gave no source folder:\n${result.output}`);

  return found;
}

/** Packs `files` in a folder of the archive's name, as a GitHub archive does. */
export async function packArchive(workspace: string, name: string, files: Readonly<Record<string, string>>): Promise<Archive> {
  const source = join(workspace, "source", name);
  const path = join(workspace, `${name}.tar.gz`);

  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), text);
  }

  const packed = await run(["tar", "-czf", path, "-C", join(workspace, "source"), name]);

  if (packed.code !== 0) throw new Error(`tar failed: ${packed.output}`);

  return { path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex"), url: `file:///${path.replaceAll("\\", "/").replace(/^\//u, "")}` };
}
