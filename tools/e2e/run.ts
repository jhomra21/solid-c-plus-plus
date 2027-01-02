/**
 * `bun run test:e2e` (D-68): every E2E file, those that can share the machine in parallel, then the others one at a time with
 * nothing next to them. `bun test tools/e2e/<file>` still runs one file on its own.
 *
 * Ways this can fail, written before the code (D-18), and what stops each:
 *
 *  1. A test file is in neither group and never runs (new, renamed, in a subfolder) -> the files are found on disk by the names
 *     bun itself takes for tests, and every file that is not listed runs in parallel.
 *  2. A listed file was renamed or deleted, so its new name runs beside the others and nobody notices -> an entry with no file fails.
 *  3. A file runs twice, because a path given to bun is a substring filter that also matches another file -> every file is passed
 *     as a `./` path, which bun takes as that one file.
 *  4. A failure in one group is lost because the other passes, or the second group never runs after a failure -> both always run,
 *     and either one failing, crashing or being killed fails the command.
 *  5. A group with no files starts `bun test` with no paths, which runs the whole repository -> an empty group is not started.
 *  6. Two files write the same path and one deletes or overwrites what the other is reading -> each file writes into its own folder.
 *  7. A file that measures time, CPU, memory, frames or wake-ups, sends real input or counts on its window runs beside others ->
 *     it is listed below, with the reason.
 *  8. The parallel group takes the whole of a developer machine, which other work also runs on (D-69) -> it takes the job limit of
 *     tools/build/jobs.ts and runs below normal priority there. The files run one at a time keep normal priority, as they measure time.
 *     A file with a CI step of its own is not run here, and the output names the command that runs it.
 *  9. A name filter (-t) matches tests of one group only, and bun fails the other for matching none -> a filtered run is one group,
 *     one file at a time, which fails only when no file has a match.
 */
import { join } from "node:path";

import { jobLimit, lowerPriority } from "../build/jobs.ts";

const DIRECTORY = join("tools", "e2e");

/** How long each file took, so bun starts the slowest first and balances `--shard`. `bun run test:e2e --update-timings` rewrites it. */
const TIMINGS = `--timings=${join(DIRECTORY, "timings.json")}`;

/** The names `bun test` itself takes for test files. */
const TEST_FILES = "**/*{.,_}{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}";

/** The files that run with nothing next to them, and why. A new file runs in parallel until it is listed here. */
const ALONE = {
  "bench.test.ts": "times frames",
  "damage.test.ts": "counts the frames an idle window presents",
  "dev.test.ts": "times reloads, measures memory and idle CPU, posts input to windows and drives a browser",
  "events.test.ts": "posts pointer messages to a window it finds by title",
  "fuzz.test.ts": "has a wall-time limit",
  "hello.test.ts": "counts the frames an idle window draws",
  "pointer-window.test.ts": "posts pointer messages to a window it finds by title",
  "reconcile.test.ts": "has a wall-time limit",
  "services.test.ts": "opens windows one after the other, posts input to them and counts their frames and wake-ups",
  "startup.test.ts": "launches real windows and reads the time of each startup step",
  "stress-daw.test.ts": "times frames and counts allocations",
  "timers.test.ts": "times timers, measures idle CPU and counts wake-ups",
  "wake.test.ts": "counts wake-ups on its window",
  "wasm.test.ts": "times frames in a browser and builds the web site",
} satisfies Readonly<Record<string, string>>;

/** Files with a command and a CI step of their own, so the steps stay short. They also run with nothing next to them. */
const APART = {
  "launch-apps.test.ts": "bun run test:e2e:launch",
  "launch-storage.test.ts": "bun run test:e2e:launch",
} satisfies Readonly<Record<string, string>>;

const NAME_FILTER = /^(-t|--test-name-pattern)(=|$)/u;

type Groups = { readonly together: readonly string[]; readonly alone: readonly string[] };

function groupsOf(files: readonly string[]): Groups {
  const unknown = [...Object.keys(ALONE), ...Object.keys(APART)].filter((name) => !files.includes(name));

  if (unknown.length > 0) throw new Error(`tools/e2e/run.ts lists files that are not in ${DIRECTORY}: ${unknown.join(", ")}`);

  return { together: files.filter((name) => !(name in ALONE) && !(name in APART)), alone: files.filter((name) => name in ALONE) };
}

/** Runs `bun test` on those files and returns whether it passed. */
async function passes(title: string, files: readonly string[], flags: readonly string[], shared = false): Promise<boolean> {
  if (files.length === 0) return true;
  console.log(`\n==> ${title}: ${files.length} files`);
  const paths = files.map((name) => `./${DIRECTORY.replaceAll("\\", "/")}/${name}`);
  const child = Bun.spawn([process.execPath, "test", TIMINGS, ...flags, ...paths], { stdout: "inherit", stderr: "inherit" });

  if (shared) lowerPriority(child.pid);

  const code = await child.exited;
  const passed = code === 0 && child.signalCode === null;

  console.log(`==> ${title}: ${passed ? "passed" : `FAILED (${child.signalCode ?? `exit ${code}`})`}`);

  return passed;
}

async function main(flags: readonly string[]): Promise<number> {
  const found = await Array.fromAsync(new Bun.Glob(TEST_FILES).scan({ cwd: DIRECTORY }));
  const files = found.map((name) => name.replaceAll("\\", "/")).sort();
  const { together, alone } = groupsOf(files);

  if (flags.some((flag) => NAME_FILTER.test(flag))) return (await passes("filtered, one at a time", files, flags)) ? 0 : 1;

  for (const [name, command] of Object.entries(APART)) console.log(`${name} is not run here: ${command}`);

  const first = await passes("in parallel", together, [`--parallel=${jobLimit()}`, ...flags], true);
  const second = await passes("one at a time", alone, flags);

  return first && second ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
