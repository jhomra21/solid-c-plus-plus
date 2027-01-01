import { buildTargets, inherit } from "./sanitizer.ts";
import { hostEnvironment } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

/**
 * bun run test:tsan: builds mac-tsan (our C++ and Objective-C++ under ThreadSanitizer) and runs the tests of the code that crosses
 * threads. macOS only: MSVC has no thread sanitizer. V8 and Dawn are prebuilt without it, so it sees a race inside them only
 * through the system calls it intercepts.
 */
const PRESET = "mac-tsan";

/** The executables the tests below start. */
const TARGETS = ["scx-race-lab", "scx-hello", "scx-hello-solid", "scx-app", "scx-services-lab"] as const;

const TESTS = ["tools/e2e/race.test.ts", "tools/e2e/services.test.ts"] as const;

async function main(): Promise<number> {
  if (process.platform !== "darwin") throw new Error("test:tsan runs on macOS only: MSVC has no thread sanitizer.");
  const environment = await hostEnvironment();
  const built = await buildTargets(PRESET, TARGETS, environment);

  if (built !== 0) return built;
  const environmentForTests: Environment = { ...environment, TSAN_OPTIONS: "halt_on_error=1:second_deadlock_stack=1", SCX_PRESET: PRESET, SCX_BACKENDS: "v8" };

  return inherit(["bun", "test", ...TESTS], environmentForTests);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
}
