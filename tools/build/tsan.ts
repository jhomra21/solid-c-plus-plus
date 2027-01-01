import { buildTargets, inherit } from "./sanitizer.ts";
import { hostEnvironment } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

/**
 * bun run test:tsan: builds mac-tsan (our C++ and Objective-C++ under ThreadSanitizer) and runs the tests of the code that crosses
 * threads. macOS only: MSVC has no thread sanitizer. V8 and Dawn are prebuilt without it, so it sees a race inside them only
 * through the system calls it intercepts.
 *
 * bun run test:tsan:services runs the tests of the service bridge, whose two threads run freely there, as a step of its own.
 * bun run test:tsan:launch does the same for Scx-launch's two services.
 */
const PRESET = "mac-tsan";

/** The executables the tests below start. */
const TARGETS = ["scx-race-lab", "scx-hello", "scx-hello-solid", "scx-app", "scx-services-lab", "scx-launch-services-lab", "scx-launch-probe"] as const;

const TESTS = ["tools/e2e/race.test.ts"] as const;

const SERVICE_TESTS = ["tools/e2e/services.test.ts"] as const;

/** The completion handler of an opened app runs on a thread of the system. */
const LAUNCH_TESTS = ["./tools/e2e/launch-apps.test.ts", "./tools/e2e/launch-storage.test.ts"] as const;

function testsFor(part: string | undefined): readonly string[] {
  if (part === "--launch") return LAUNCH_TESTS;

  return part === "--services" ? SERVICE_TESTS : TESTS;
}

async function main(argv: readonly string[]): Promise<number> {
  if (process.platform !== "darwin") throw new Error("test:tsan runs on macOS only: MSVC has no thread sanitizer.");
  const environment = await hostEnvironment();
  const built = await buildTargets(PRESET, TARGETS, environment);

  if (built !== 0) return built;
  const environmentForTests: Environment = { ...environment, TSAN_OPTIONS: "halt_on_error=1:second_deadlock_stack=1", SCX_PRESET: PRESET, SCX_BACKENDS: "v8" };

  return inherit(["bun", "test", ...testsFor(argv[0])], environmentForTests);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
}
