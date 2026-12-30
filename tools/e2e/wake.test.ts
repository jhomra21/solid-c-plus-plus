/**
 * macOS: a window callback that only queues an event must still end the loop's OS wait (engine/platform/README.md, failures 8
 * to 10). `scx-wake-lab` fires each callback without an NSEvent, on a hidden window, so nothing else ends the wait. The checks
 * count: an event delivered by a wait that ran to its limit was slept on. Output is kept in artifacts/e2e/wake/.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureDirectory, runExecutable } from "./examples.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "wake");
const TIMEOUT_MS = 60_000;

type Step = { readonly type: "step"; readonly name: string; readonly when: string; readonly delivered: boolean; readonly byTimeout: boolean; readonly frames: number };

type Quiet = { readonly type: "quiet"; readonly frames: number; readonly events: number; readonly wakes: number };

describe.skipIf(process.platform !== "darwin")("a window event ends the OS wait", () => {
  let lines: readonly (Step | Quiet)[] = [];

  beforeAll(async () => {
    const run = await runExecutable("scx-wake-lab", []);

    ensureDirectory(ARTIFACT_DIR);
    writeFileSync(join(ARTIFACT_DIR, "wake.jsonl"), run.stdout);
    expect(run.code, run.stderr).toBe(0);
    // SAFETY: the lab prints these two shapes (engine/platform-mac/wake-lab/main.mm); each case below asserts the members.
    lines = run.stdout.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Step | Quiet);
  }, TIMEOUT_MS);

  const steps = (when: string): readonly Step[] => lines.filter((line): line is Step => line.type === "step" && line.when === when);

  const expected = [
    { name: "restore", delivered: true, byTimeout: false, frames: 1 },
    { name: "resign-key", delivered: true, byTimeout: false, frames: 0 },
    { name: "resize", delivered: true, byTimeout: false, frames: 1 },
  ];

  test("[event-in-wait] a callback that runs while the loop sleeps ends the sleep, and its frame is drawn", () => {
    expect(steps("in-wait")).toMatchObject(expected);
  });

  test("[event-before-wait] an event queued between two waits is not slept on", () => {
    expect(steps("before-wait")).toMatchObject(expected);
  });

  test("[quiet-after] with nothing queued the loop sleeps and draws nothing", () => {
    const quiet = lines.find((line): line is Quiet => line.type === "quiet");

    expect(quiet).toMatchObject({ frames: 0, events: 0 });
    // A busy loop wakes thousands of times in the quiet second; the OS may send an app a few messages of its own.
    expect(quiet?.wakes).toBeLessThan(20);
  });
});
