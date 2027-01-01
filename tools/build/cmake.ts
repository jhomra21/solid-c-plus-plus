import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { emscriptenEnvironment } from "./emsdk.ts";
import { jobLimit, lowerPriority } from "./jobs.ts";
import { findCmake, hostEnvironment, requireNinja } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

const COMMANDS = ["configure", "build", "smoke"] as const;

type Command = (typeof COMMANDS)[number];

function isCommand(value: string | undefined): value is Command {
  return COMMANDS.some((command) => command === value);
}

export function defaultPreset(platform: string): string {
  return platform === "win32" ? "win-debug" : "mac-debug";
}

/** The browser build: Emscripten from build/emsdk compiles it on any host, and it needs no MSVC environment. */
export function isWasmPreset(preset: string): boolean {
  return preset.startsWith("wasm-");
}

export function presetIsForHost(preset: string, platform: string): boolean {
  if (isWasmPreset(preset)) return true;

  return platform === "win32" ? preset.startsWith("win-") : preset.startsWith("mac-") || preset === "spike-jsc";
}

async function run(command: readonly string[], environment: Environment): Promise<number> {
  const child = Bun.spawn([...command], { stdout: "inherit", stderr: "inherit", env: environment });

  return child.exited;
}

async function build(cmake: string, preset: string, environment: Environment): Promise<number> {
  const jobs = String(jobLimit());
  // emcc and wasm-opt start threads of their own inside one job.
  const limited: Environment = { ...environment, EMCC_CORES: jobs, BINARYEN_CORES: jobs };
  const child = Bun.spawn([cmake, "--build", join("build", preset), "--parallel", jobs], { stdout: "inherit", stderr: "inherit", env: limited });

  lowerPriority(child.pid);

  return child.exited;
}

/** clang-tidy reads build/compile_commands.json by default (D-25). */
function publishCompileDatabase(preset: string): void {
  const source = join("build", preset, "compile_commands.json");

  if (!existsSync(source)) throw new Error(`${source} was not produced by configure.`);
  copyFileSync(source, join("build", "compile_commands.json"));
}

function smokePath(preset: string): string {
  return join("build", preset, "bin", process.platform === "win32" ? "scx-smoke.exe" : "scx-smoke");
}

/** Emscripten's compiler and Python, ahead of the host's PATH. */
async function wasmEnvironment(): Promise<Environment> {
  const base: Environment = {};

  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) base[name] = value;
  }

  return emscriptenEnvironment(base);
}

async function execute(command: Command, preset: string): Promise<number> {
  const wasm = isWasmPreset(preset);
  const environment = wasm ? await wasmEnvironment() : await hostEnvironment();

  if (command === "smoke") return run([smokePath(preset)], environment);
  const cmake = await findCmake();

  requireNinja(environment);

  if (command === "build") return build(cmake, preset, environment);
  const code = await run([cmake, "--preset", preset], environment);

  // The browser build's database holds emcc commands: clang-tidy keeps reading the native one (D-25).
  // A sanitizer preset's flags would make clang-tidy see a different build, so it never publishes.
  if (code === 0 && !wasm && !/-[at]san$/u.test(preset)) publishCompileDatabase(preset);

  return code;
}

async function main(argv: readonly string[]): Promise<number> {
  const command = argv[0];

  if (!isCommand(command)) throw new Error(`usage: bun tools/build/cmake.ts <${COMMANDS.join("|")}> [preset]`);
  const preset = argv[1] ?? defaultPreset(process.platform);

  if (!presetIsForHost(preset, process.platform)) throw new Error(`preset ${preset} cannot run on ${process.platform}.`);

  if (command === "build" && !existsSync(join("build", preset, "CMakeCache.txt"))) throw new Error(`build/${preset} is not configured. Run bun run configure ${preset} first.`);

  if (command === "smoke" && isWasmPreset(preset)) throw new Error("the browser build has no smoke executable; run bun run test:e2e for the WASM checks.");

  if (command === "smoke" && !existsSync(smokePath(preset))) throw new Error(`${smokePath(preset)} is missing. Run bun run build ${preset} first.`);

  return execute(command, preset);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
}
