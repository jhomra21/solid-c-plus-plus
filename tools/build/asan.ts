import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { jobLimit, lowerPriority } from "./jobs.ts";
import { findCmake, hostEnvironment, requireNinja } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

/**
 * bun run test:asan (Phase 1 M5, D-57 Q6): builds the sanitizer preset and runs the C++-only end-to-end tests against it.
 * The preset is win-asan on Windows (MSVC AddressSanitizer, which has no leak check) and mac-asan on macOS (AddressSanitizer and
 * UBSan, with the leak check where the compiler's runtime has one). The JS executables are not built or run: V8 and JavaScriptCore
 * are prebuilt without the sanitizer, and their engines would drown the report.
 */

/** The executables the tests below start. */
const TARGETS = ["scx-hello", "scx-paint-lab", "scx-reconcile-lab", "scx-ops-replay", "scx-ops-fuzz", "scx-layout-fuzz", "scx-bench-static", "scx-smoke", "scx-gen", "scx-text-lab-cli"] as const;

/** The test files that run only these executables. */
const TESTS = [
  "tools/e2e/hello.test.ts",
  "tools/e2e/hello-script.test.ts",
  "tools/e2e/pointer-window.test.ts",
  "tools/e2e/paint-lab.test.ts",
  "tools/e2e/reconcile.test.ts",
  "tools/e2e/ops-replay.test.ts",
  "tools/e2e/fuzz.test.ts",
  "tools/e2e/layout-fuzz.test.ts",
  "tools/e2e/damage.test.ts",
  "tools/e2e/bench.test.ts",
  "tools/e2e/gen.test.ts",
  "tools/e2e/text-layout.test.ts",
  "tools/e2e/text-caret.test.ts",
] as const;

/** A case that runs only these executables, in a file whose other cases need the JS ones: a layout evicted while in use is a read of freed memory. */
const CASE = ["tools/e2e/text-cache.test.ts", "--test-name-pattern", "cache-keeps-used"] as const;

/** With no leak check in ASan, macOS runs these under `leaks --atExit` on the plain debug build (ASan replaces malloc, which leaks reads). */
const LEAK_RUNS: readonly (readonly string[])[] = [
  ["scx-hello", "--snap", "artifacts/asan/leaks-hello.png"],
  ["scx-paint-lab", "--scene", "combined", "--snap", "artifacts/asan/leaks-paint-lab.png"],
  ["scx-reconcile-lab", "--scene", "text", "--snap", "artifacts/asan/leaks-reconcile.png"],
];

function defaultPreset(): string {
  return process.platform === "win32" ? "win-asan" : "mac-asan";
}

async function run(command: readonly string[], environment: Environment): Promise<{ code: number; text: string }> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe", env: environment });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, text: out + err };
}

async function inherit(command: readonly string[], environment: Environment): Promise<number> {
  const child = Bun.spawn([...command], { stdout: "inherit", stderr: "inherit", env: environment });

  return child.exited;
}

/** Configures the preset when its build folder has no cache, then builds the targets. A fresh CI checkout has only the preset it asked for. */
async function build(preset: string, environment: Environment): Promise<number> {
  const cmake = await findCmake();

  requireNinja(environment);

  if (!existsSync(join("build", preset, "CMakeCache.txt"))) {
    const configured = await inherit([cmake, "--preset", preset], environment);

    if (configured !== 0) return configured;
  }

  const command = [cmake, "--build", join("build", preset), "--parallel", String(jobLimit()), "--target", ...TARGETS];
  const child = Bun.spawn(command, { stdout: "inherit", stderr: "inherit", env: environment });

  lowerPriority(child.pid);

  return child.exited;
}

/** Sanitizer options for the tests. Windows takes none: its runtime has no leak check and reads no leak option. */
function sanitizerOptions(leaks: boolean): Environment {
  if (process.platform === "win32") return {};

  return {
    ASAN_OPTIONS: `detect_leaks=${leaks ? 1 : 0}:abort_on_error=0:halt_on_error=1`,
    UBSAN_OPTIONS: "print_stacktrace=1:halt_on_error=1",
  };
}

/** Whether this macOS compiler's AddressSanitizer runtime can check for leaks (Apple clang on arm64 cannot). */
async function leakCheckWorks(preset: string, environment: Environment): Promise<boolean> {
  const probe = await run([join("build", preset, "bin", "scx-smoke")], { ...environment, ...sanitizerOptions(true) });

  return probe.code === 0 && !probe.text.includes("not supported");
}

async function leaksTool(): Promise<number> {
  mkdirSync(join("artifacts", "asan"), { recursive: true });
  const environment = await hostEnvironment();
  const built = await build("mac-debug", environment);

  if (built !== 0) return built;

  for (const [name, ...args] of LEAK_RUNS) {
    const leaks = await run(["leaks", "--atExit", "--", join("build", "mac-debug", "bin", name ?? ""), ...args], environment);

    console.log(`leaks --atExit ${name}: ${leaks.text.split("\n").find((line) => line.includes("leaks for")) ?? "no summary line"}`);

    if (leaks.code !== 0) return leaks.code;
  }

  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const preset = argv[0] ?? defaultPreset();
  const environment = await hostEnvironment();
  const built = await build(preset, environment);

  if (built !== 0) return built;

  const leaks = process.platform === "darwin" && (await leakCheckWorks(preset, environment));

  if (process.platform === "darwin") console.log(leaks ? "LeakSanitizer: on" : "LeakSanitizer: not supported by this compiler's runtime, using leaks --atExit");

  const environmentForTests: Environment = { ...environment, ...sanitizerOptions(leaks), SCX_PRESET: preset, SCX_BACKENDS: "v8" };
  const files = await inherit(["bun", "test", ...TESTS], environmentForTests);
  const tested = files === 0 ? await inherit(["bun", "test", ...CASE], environmentForTests) : files;

  if (tested !== 0 || process.platform !== "darwin" || leaks) return tested;

  return leaksTool();
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
}
