import { existsSync } from "node:fs";
import { join } from "node:path";

import { jobLimit, lowerPriority } from "./jobs.ts";
import { findCmake, requireNinja } from "./toolchain.ts";

import type { Environment } from "./msvc.ts";

/** What the sanitizer runs share (asan.ts, tsan.ts). */

/** Runs a command with its output on this terminal and returns its exit code. */
export async function inherit(command: readonly string[], environment: Environment): Promise<number> {
  const child = Bun.spawn([...command], { stdout: "inherit", stderr: "inherit", env: environment });

  return child.exited;
}

/** Configures the preset when its build folder has no cache, then builds the targets. A fresh CI checkout has only the preset it asked for. */
export async function buildTargets(preset: string, targets: readonly string[], environment: Environment): Promise<number> {
  const cmake = await findCmake();

  requireNinja(environment);

  if (!existsSync(join("build", preset, "CMakeCache.txt"))) {
    const configured = await inherit([cmake, "--preset", preset], environment);

    if (configured !== 0) return configured;
  }

  const command = [cmake, "--build", join("build", preset), "--parallel", String(jobLimit()), "--target", ...targets];
  const child = Bun.spawn(command, { stdout: "inherit", stderr: "inherit", env: environment });

  lowerPriority(child.pid);

  return child.exited;
}
