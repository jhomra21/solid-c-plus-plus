import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { EMSDK_DIRECTORY } from "../build/emsdk.ts";
import { msvcEnvironment } from "../build/msvc.ts";
import { LLVM_BIN_ENV, requireLlvmTool } from "./llvm.ts";

import { checkBuildFlags } from "./build-flags.ts";
import { jobLimit } from "../build/jobs.ts";
import { runPerFile } from "./pool.ts";

import type { Selection } from "./changed.ts";

import type { Environment } from "../build/msvc.ts";
import type { LlvmTool } from "./llvm.ts";

export type StepOutcome = { readonly ok: boolean; readonly detail: string };

export type Step = { readonly name: string; readonly run: () => Promise<StepOutcome> };

export const COMPILE_DB_ENV = "SCX_COMPILE_DB_DIR";
const DEFAULT_COMPILE_DB_DIR = "build";
const CLI = "tools/lint/anti-slop-cpp/cli.ts";

/** Keeps command lines under the Windows limit. */
const FILES_PER_COMMAND = 60;

async function exitCodeOf(command: readonly string[], environment?: Environment): Promise<number> {
  const child = Bun.spawn([...command], { stdout: "inherit", stderr: "inherit", env: environment });

  return child.exited;
}

function outcomeOf(code: number): StepOutcome {
  return { ok: code === 0, detail: code === 0 ? "passed" : `exit ${code}` };
}

async function runInChunks(prefix: readonly string[], files: readonly string[], environment?: Environment): Promise<StepOutcome> {
  let worst = 0;

  for (let index = 0; index < files.length; index += FILES_PER_COMMAND) {
    const code = await exitCodeOf([...prefix, ...files.slice(index, index + FILES_PER_COMMAND)], environment);

    if (code !== 0) worst = code;
  }

  return outcomeOf(worst);
}

async function tidyInParallel(command: readonly string[], files: readonly string[], environment?: Environment): Promise<StepOutcome> {
  const jobs = jobLimit();
  // The pool reads clang-tidy through a pipe, where it would drop the color it uses on a terminal.
  const color = process.stdout.isTTY ? ["--use-color"] : [];
  const { checked, failed } = await runPerFile([...command, ...color], files, jobs, environment);

  console.log(`checked ${checked} of ${files.length} files, ${jobs} at a time`);

  if (failed === 0 && checked === files.length) return { ok: true, detail: "passed" };

  return { ok: false, detail: `${failed} of ${files.length} files failed, ${checked} checked` };
}

const NO_CPP: StepOutcome = { ok: true, detail: "no C++ files" };
const NONE_AFFECTED: StepOutcome = { ok: true, detail: "no C++ file is affected by the changes" };

/** The files of a clang-tidy step that the changes reach, printed with why. Every file without a selection. */
function narrowed(files: readonly string[], selection: Selection | null): readonly string[] {
  if (selection === null) return files;
  const chosen = files.filter((file) => selection.files.has(file));

  console.log(`checking ${chosen.length} of ${files.length} files`);

  for (const file of chosen) console.log(`  ${file}  (${selection.files.get(file)})`);

  return chosen;
}

function llvmStep(name: string, tool: LlvmTool, files: readonly string[], arguments_: readonly string[]): Step {
  return {
    name,
    run: async () => {
      if (files.length === 0) return NO_CPP;
      const path = await requireLlvmTool(tool);

      return runInChunks([path, ...arguments_], files);
    },
  };
}

export function oxlintStep(fix: boolean): Step {
  const flags = fix ? ["--fix"] : ["--deny-warnings", "--report-unused-disable-directives"];

  return { name: "oxlint", run: async () => outcomeOf(await exitCodeOf([process.execPath, "x", "oxlint", ...flags, "."])) };
}

export function antiSlopCppStep(fix: boolean, files: readonly string[]): Step {
  return {
    name: "anti-slop-cpp",
    run: async () => (files.length === 0 ? NO_CPP : runInChunks([process.execPath, CLI, ...(fix ? ["--fix"] : [])], files)),
  };
}

/** D-58 C: no fast-math flag in CMakeLists.txt, cmake/ or the presets. */
export function buildFlagsStep(): Step {
  return { name: "build-flags", run: () => checkBuildFlags() };
}

export function clangFormatStep(fix: boolean, files: readonly string[]): Step {
  return llvmStep("clang-format", "clang-format", files, fix ? ["-i"] : ["--dry-run", "--Werror"]);
}

function compileDbDirectory(): string {
  const configured = Bun.env[COMPILE_DB_ENV];

  return configured === undefined || configured === "" ? DEFAULT_COMPILE_DB_DIR : configured;
}

/** The compile database holds cl-style commands on Windows, so clang-tidy needs INCLUDE and LIB from vcvars64 to find the standard headers. */
async function tidyEnvironment(): Promise<Environment | undefined> {
  return process.platform === "win32" ? msvcEnvironment() : undefined;
}

/**
 * Sources written for the other operating system (a platform-win/ or platform-mac/ directory, or a _win/_mac
 * suffix; _wasm files on every host) are not in this host's compile database and include headers that only exist there, so clang-tidy
 * cannot parse them. The other platform's CI job lints them; the skipped paths are printed.
 */
const WINDOWS_ONLY_SOURCES = /(^|\/)platform-win\/|_win\.(cc|mm|h)$/u;
const MAC_ONLY_SOURCES = /(^|\/)platform-mac\/|_mac\.(cc|mm|h)$/u;

/** The WebAssembly build's sources (engine/wasm, _wasm files) include the Emscripten port's webgpu.h and emscripten headers and are not in a native compile database; clang-tidy (wasm) checks them instead. */
const WASM_ONLY_SOURCES = /(^|\/)platform-wasm\/|_wasm\.(cc|h)$|(^|\/)engine\/wasm\/(src|include)\//u;

function otherPlatformPattern(platform: string): RegExp {
  if (platform === "darwin") return new RegExp(`${WINDOWS_ONLY_SOURCES.source}|${WASM_ONLY_SOURCES.source}`, "u");

  return platform === "win32" ? new RegExp(`${MAC_ONLY_SOURCES.source}|${WASM_ONLY_SOURCES.source}`, "u") : WASM_ONLY_SOURCES;
}

type PlatformSplit = { readonly own: string[]; readonly other: string[] };

function splitOtherPlatform(files: readonly string[]): PlatformSplit {
  const pattern = otherPlatformPattern(process.platform);
  const other = files.filter((file) => pattern.test(file));
  const split: PlatformSplit = { own: files.filter((file) => !other.includes(file)), other };

  return split;
}

export function clangTidyStep(allFiles: readonly string[], selection: Selection | null = null): Step {
  const { own, other } = splitOtherPlatform(allFiles);

  return {
    name: "clang-tidy",
    run: async () => {
      if (other.length > 0) console.log(`skipped, written for another platform:\n  ${other.join("\n  ")}`);

      if (own.length === 0) return NO_CPP;
      const files = narrowed(own, selection);

      if (files.length === 0) return NONE_AFFECTED;
      const directory = compileDbDirectory();

      if (!existsSync(join(directory, "compile_commands.json"))) {
        return {
          ok: false,
          detail: `${directory}/compile_commands.json is missing, so clang-tidy cannot run on ${files.length} C++ file(s). Configure the build with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON, or set ${COMPILE_DB_ENV} to the directory that holds it. LLVM tools are located through PATH or ${LLVM_BIN_ENV}.`,
        };
      }

      const path = await requireLlvmTool("clang-tidy");

      return tidyInParallel([path, "-p", directory, "--quiet"], files, await tidyEnvironment());
    },
  };
}

/** The WebAssembly build's compile database and the sysroot that emcc adds to its commands (failure modes in tools/lint/README.md). */
export const WASM_COMPILE_DB_ENV = "SCX_WASM_COMPILE_DB_DIR";
const DEFAULT_WASM_COMPILE_DB_DIR = join("build", "wasm-release");
const WASM_TIDY_DIR = join("build", "wasm-tidy");
const WASM_TARGET = "wasm32-unknown-emscripten";

type CompileEntry = {
  readonly file: string;
  readonly directory: string;
  readonly command?: string;
  readonly arguments?: readonly string[];
};

/** Emscripten's `--use-port=` (the emdawnwebgpu port) is not a clang flag, so clang-tidy rejects it. */
const EMCC_ONLY_FLAG = /\s--use-port=\S+/gu;
const EMCC_ONLY_ARGUMENT = /^--use-port=/u;

function withoutEmccFlags(entry: CompileEntry): CompileEntry {
  const command = entry.command === undefined ? {} : { command: entry.command.replace(EMCC_ONLY_FLAG, "") };
  const argumentList = entry.arguments === undefined ? {} : { arguments: entry.arguments.filter((argument) => !EMCC_ONLY_ARGUMENT.test(argument)) };

  return { ...entry, ...command, ...argumentList };
}

/** The database to read: the variable's directory when it is set (then it must exist), else the default one, or null when neither exists. */
function wasmCompileDatabaseDirectory(): string | null {
  const configured = Bun.env[WASM_COMPILE_DB_ENV];

  if (configured !== undefined && configured !== "") return configured;

  return existsSync(join(DEFAULT_WASM_COMPILE_DB_DIR, "compile_commands.json")) ? DEFAULT_WASM_COMPILE_DB_DIR : null;
}

/** The target and sysroot flags that emcc adds itself, so the headers and the target match the wasm build. */
function wasmTidyArguments(sysroot: string): string[] {
  return [
    `--extra-arg=--target=${WASM_TARGET}`,
    `--extra-arg=--sysroot=${sysroot}`,
    "--extra-arg=-isystem",
    `--extra-arg=${join(sysroot, "include", "compat")}`,
  ];
}

/** The WebAssembly-only sources, checked against the wasm build's compile database with the same .clang-tidy config. */
export function wasmClangTidyStep(allFiles: readonly string[], selection: Selection | null = null): Step {
  const own = allFiles.filter((file) => WASM_ONLY_SOURCES.test(file));

  return {
    name: "clang-tidy (wasm)",
    run: async () => {
      if (own.length === 0) return NO_CPP;
      const files = narrowed(own, selection);

      if (files.length === 0) return NONE_AFFECTED;
      const directory = wasmCompileDatabaseDirectory();

      if (directory === null) {
        const database = join(DEFAULT_WASM_COMPILE_DB_DIR, "compile_commands.json");

        return {
          ok: true,
          detail: `skipped: ${files.length} WebAssembly file(s) not checked, because ${database} is missing. Run bun run configure wasm-release to check them.`,
        };
      }

      const database = join(directory, "compile_commands.json");

      if (!existsSync(database)) {
        return { ok: false, detail: `${database} is missing, and ${WASM_COMPILE_DB_ENV} is set. Run bun run configure wasm-release, or unset the variable.` };
      }

      const sysroot = join(EMSDK_DIRECTORY, "upstream", "emscripten", "cache", "sysroot");

      if (!existsSync(sysroot)) {
        return { ok: false, detail: `the Emscripten sysroot is missing at ${sysroot}. Run bun run build wasm-release, which creates it.` };
      }

      const wanted = new Set(files.map((file) => resolve(file)));
      const all: CompileEntry[] = JSON.parse(readFileSync(database, "utf8"));
      const entries = all.filter((entry) => wanted.has(resolve(entry.directory, entry.file)));
      const covered = new Set(entries.map((entry) => resolve(entry.directory, entry.file)));
      // Headers have no compile command of their own: clang-tidy checks them through a source that includes them.
      const missing = files.filter((file) => file.endsWith(".cc") && !covered.has(resolve(file)));

      if (missing.length > 0) return { ok: false, detail: `no compile command in ${database} for:\n  ${missing.join("\n  ")}` };

      // The filtered copy lives in build/, so the build's own database is not changed.
      mkdirSync(WASM_TIDY_DIR, { recursive: true });
      writeFileSync(join(WASM_TIDY_DIR, "compile_commands.json"), JSON.stringify(entries.map(withoutEmccFlags), null, 2));
      const path = await requireLlvmTool("clang-tidy");

      return tidyInParallel([path, "-p", WASM_TIDY_DIR, "--quiet", ...wasmTidyArguments(sysroot)], files);
    },
  };
}
