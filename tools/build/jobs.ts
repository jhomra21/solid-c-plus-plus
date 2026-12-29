import { availableParallelism, constants, setPriority, totalmem } from "node:os";

export const JOBS_ENV = "SCX_JOBS";

/** One clang-tidy peaked at 680 MB on the largest files here (V8, Dawn), the largest of any job; 1 GiB leaves room for growth. */
const MEMORY_PER_JOB = 1024 ** 3;

const ON_CI = Bun.env["CI"] === "true";

/**
 * How many processes a build, a lint step or a test group runs at once: SCX_JOBS, else every core on CI and at most 8 and half
 * of the cores on a developer machine, which runs other work too (D-69), as far as the memory allows.
 */
export function jobLimit(): number {
  const configured = Bun.env[JOBS_ENV];

  if (configured !== undefined && configured !== "") {
    if (!/^[1-9]\d*$/u.test(configured)) throw new Error(`${JOBS_ENV} must be a whole number above 0, not "${configured}"`);

    return Number(configured);
  }

  const cores = availableParallelism();
  const share = ON_CI ? cores : Math.min(8, Math.floor(cores / 2));

  return Math.max(1, Math.min(share, Math.floor(totalmem() / MEMORY_PER_JOB)));
}

/** Puts a child, and what it starts from then on, below normal priority on a developer machine. */
export function lowerPriority(pid: number): void {
  if (ON_CI) return;

  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // It has already exited.
  }
}
