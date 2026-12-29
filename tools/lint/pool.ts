import { constants, setPriority, totalmem } from "node:os";

import { processLimit } from "../build/jobs.ts";
import type { Environment } from "../build/msvc.ts";

export const LINT_JOBS_ENV = "SCX_LINT_JOBS";

/** One clang-tidy peaked at 680 MB on the largest files here (V8, Dawn); 1 GiB leaves room for growth. */
const MEMORY_PER_PROCESS = 1024 ** 3;

/** How many processes run at once: the variable, else processLimit() as far as the memory allows. */
export function lintJobs(): number {
  const configured = Bun.env[LINT_JOBS_ENV];

  if (configured === undefined || configured === "") {
    return Math.max(1, Math.min(processLimit(), Math.floor(totalmem() / MEMORY_PER_PROCESS)));
  }

  if (!/^[1-9]\d*$/u.test(configured)) throw new Error(`${LINT_JOBS_ENV} must be a whole number above 0, not "${configured}"`);

  return Number(configured);
}

type FileRun = { readonly started: boolean; readonly ok: boolean; readonly stdout: string; readonly stderr: string };

/** The first line of a finding. Its notes and code excerpts follow it, up to the next one. */
const FINDING = /^(?=\S.*:\d+:\d+: (?:error|warning): )/mu;

/**
 * The output without the findings already in `seen`. A header is read once for each file that includes it, so one finding
 * in a common header would otherwise print over a hundred times, with either slash in its path.
 */
function unseen(output: string, seen: Set<string>): string {
  return Bun.stripANSI(output) === ""
    ? output
    : output
        .split(FINDING)
        .filter((block) => {
          const key = Bun.stripANSI(block).replaceAll("\\", "/").trimEnd();

          if (seen.has(key)) return false;
          seen.add(key);

          return true;
        })
        .join("");
}

function lowerPriority(pid: number): void {
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // It has already exited.
  }
}

async function runFile(command: readonly string[], file: string, environment?: Environment): Promise<FileRun> {
  try {
    const child = Bun.spawn([...command, file], { stdout: "pipe", stderr: "pipe", env: environment });

    if (Bun.env["CI"] !== "true") lowerPriority(child.pid);

    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    const ok = code === 0 && child.signalCode === null;
    // Exit 1 with findings is what clang-tidy does with them; anything else would not say which file it was.
    const explained = code === 1 && child.signalCode === null && FINDING.test(Bun.stripANSI(stdout));
    const ending = ok || explained ? "" : `failed on ${file}: ${child.signalCode ?? `exit ${code}`}\n`;

    return { started: true, ok, stdout, stderr: `${stderr}${ending}` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown failure";

    return { started: false, ok: false, stdout: "", stderr: `cannot start ${command[0]} for ${file}: ${reason}\n` };
  }
}

export type PoolResult = { readonly checked: number; readonly failed: number };

/**
 * Runs `command <file>` once for each file, `jobs` at a time. Each file's output is printed whole, in the order of `files`,
 * so two runs print the same text.
 */
export async function runPerFile(command: readonly string[], files: readonly string[], jobs: number, environment?: Environment): Promise<PoolResult> {
  const finished: (FileRun | undefined)[] = files.map(() => undefined);
  const queue = files.entries();
  let printed = 0;

  const seen = new Set<string>();

  const printFinished = (): void => {
    for (let run = finished[printed]; run !== undefined; run = finished[++printed]) {
      process.stdout.write(unseen(run.stdout, seen));
      process.stderr.write(run.stderr);
    }
  };

  const worker = async (): Promise<void> => {
    for (const [index, file] of queue) {
      finished[index] = await runFile(command, file, environment);
      printFinished();
    }
  };

  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));

  return {
    checked: finished.filter((run) => run?.started === true).length,
    failed: finished.filter((run) => run?.ok !== true).length,
  };
}
