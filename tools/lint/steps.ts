import { existsSync } from "node:fs";
import { join } from "node:path";

import { msvcEnvironment } from "../build/msvc.ts";
import { LLVM_BIN_ENV, requireLlvmTool } from "./llvm.ts";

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

const NO_CPP: StepOutcome = { ok: true, detail: "no C++ files" };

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

/** The WebAssembly build's sources (engine/wasm, _wasm files) include the Emscripten port's webgpu.h and emscripten headers and are not in a native compile database; the CI wasm job compiles them. */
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

export function clangTidyStep(allFiles: readonly string[]): Step {
  const { own: files, other } = splitOtherPlatform(allFiles);

  return {
    name: "clang-tidy",
    run: async () => {
      if (other.length > 0) console.log(`skipped, written for another platform:\n  ${other.join("\n  ")}`);

      if (files.length === 0) return NO_CPP;
      const directory = compileDbDirectory();

      if (!existsSync(join(directory, "compile_commands.json"))) {
        return {
          ok: false,
          detail: `${directory}/compile_commands.json is missing, so clang-tidy cannot run on ${files.length} C++ file(s). Configure the build with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON, or set ${COMPILE_DB_ENV} to the directory that holds it. LLVM tools are located through PATH or ${LLVM_BIN_ENV}.`,
        };
      }

      const path = await requireLlvmTool("clang-tidy");

      return runInChunks([path, "-p", directory, "--quiet"], files, await tidyEnvironment());
    },
  };
}
