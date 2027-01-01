import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { buildTargets, inherit } from "./sanitizer.ts";
import { hostEnvironment } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

/**
 * bun run test:asan (Phase 1 M5, D-57 Q6): builds the sanitizer preset and runs the C++-only end-to-end tests against it.
 * The preset is win-asan on Windows (MSVC AddressSanitizer, which has no leak check) and mac-asan on macOS (AddressSanitizer and
 * UBSan, with the leak check where the compiler's runtime has one). V8 and JavaScriptCore are prebuilt without the sanitizer, so it
 * sees only our side of them, and the other tests of JS apps do not run here.
 *
 * bun run test:asan:services runs the tests of the service bridge instead, on V8: a second thread that outlives a closing window is
 * where memory is used after it is freed. No leak check there: a call that never returns leaves its memory by design.
 *
 * bun run test:asan:launch runs the tests of Scx-launch's two services the same way.
 */

/** The executables the tests below start. */
const TARGETS = ["scx-hello", "scx-paint-lab", "scx-reconcile-lab", "scx-ops-replay", "scx-ops-fuzz", "scx-layout-fuzz", "scx-bench-static", "scx-smoke", "scx-gen", "scx-text-lab-cli", "scx-edit-cli"] as const;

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
  "tools/e2e/edit.test.ts",
] as const;

/** The last one also builds the bundle that one of the tests runs in the other two. */
const SERVICE_TARGETS = ["scx-app", "scx-services-lab", "scx-hello-solid"] as const;

const SERVICE_TESTS = ["tools/e2e/services.test.ts"] as const;

/** A case that runs only these executables, in a file whose other cases need the JS ones: a layout evicted while in use is a read of freed memory. */
const CASE = ["tools/e2e/text-cache.test.ts", "--test-name-pattern", "cache-keeps-used"] as const;

const LAUNCH_TARGETS = ["scx-launch-services-lab", "scx-launch-probe"] as const;

const LAUNCH_TESTS = ["./tools/e2e/launch-apps.test.ts", "./tools/e2e/launch-storage.test.ts"] as const;

/** What runs on V8 under the sanitizer, as steps of their own. */
const PARTS = new Map<string, { readonly targets: readonly string[]; readonly tests: readonly string[] }>([
  ["--services", { targets: SERVICE_TARGETS, tests: SERVICE_TESTS }],
  ["--launch", { targets: LAUNCH_TARGETS, tests: LAUNCH_TESTS }],
]);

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
  const built = await buildTargets("mac-debug", TARGETS, environment);

  if (built !== 0) return built;

  for (const [name, ...args] of LEAK_RUNS) {
    const leaks = await run(["leaks", "--atExit", "--", join("build", "mac-debug", "bin", name ?? ""), ...args], environment);

    console.log(`leaks --atExit ${name}: ${leaks.text.split("\n").find((line) => line.includes("leaks for")) ?? "no summary line"}`);

    if (leaks.code !== 0) return leaks.code;
  }

  return 0;
}

async function services(targets: readonly string[], tests: readonly string[]): Promise<number> {
  const preset = defaultPreset();
  const environment = await hostEnvironment();
  const built = await buildTargets(preset, targets, environment);

  if (built !== 0) return built;

  return inherit(["bun", "test", ...tests], { ...environment, ...sanitizerOptions(false), SCX_PRESET: preset, SCX_BACKENDS: "v8" });
}

async function tests(environment: Environment): Promise<number> {
  const files = await inherit(["bun", "test", ...TESTS], environment);

  return files === 0 ? inherit(["bun", "test", ...CASE], environment) : files;
}

/** The tests of the C++ executables, with the leak check that this machine has. */
async function executables(preset: string): Promise<number> {
  const environment = await hostEnvironment();
  const built = await buildTargets(preset, TARGETS, environment);

  if (built !== 0) return built;

  const leaks = process.platform === "darwin" && (await leakCheckWorks(preset, environment));

  if (process.platform === "darwin") console.log(leaks ? "LeakSanitizer: on" : "LeakSanitizer: not supported by this compiler's runtime, using leaks --atExit");

  const tested = await tests({ ...environment, ...sanitizerOptions(leaks), SCX_PRESET: preset, SCX_BACKENDS: "v8" });

  if (tested !== 0 || process.platform !== "darwin" || leaks) return tested;

  return leaksTool();
}

function main(argv: readonly string[]): Promise<number> {
  const part = PARTS.get(argv[0] ?? "");

  return part === undefined ? executables(argv[0] ?? defaultPreset()) : services(part.targets, part.tests);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
}
