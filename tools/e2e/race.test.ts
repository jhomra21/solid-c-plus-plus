/**
 * The thread sanitizer is only worth running if it reports a race and is quiet on a program that has none (services.test.ts, row 8).
 * `scx-race-lab` has a race on purpose, and does the same work under a lock, which shows that the report is about the race and not
 * about our build. Two windowed programs show that it can watch the engine with Dawn's and V8's own threads, which are prebuilt
 * without it. The last case leaves one lock of the service bridge out, which shows that the rows of services.test.ts, which run on
 * the same build, would see a race in the bridge. `bun run test:tsan` runs this on macOS; other builds have no thread sanitizer.
 */
import { describe, expect, test } from "bun:test";

import { runExecutable } from "./examples.ts";
import { DEFAULT_BACKEND } from "./js.ts";
import { LabRun } from "./services-run.ts";

const SANITIZED = (Bun.env["SCX_PRESET"] ?? "").includes("tsan");
const TIMEOUT_MS = 120_000;

describe("the thread sanitizer works with our build", () => {
  test.skipIf(!SANITIZED)("[race-reported] a data race is reported and fails the run", async () => {
    const run = await runExecutable("scx-race-lab", ["--race"]);

    expect(run.stderr).toContain("WARNING: ThreadSanitizer: data race");
    expect(run.stderr).toContain("add_without_lock");
    expect(run.code).not.toBe(0);
  });

  test("[race-reported] the same work under a lock is not reported", async () => {
    const run = await runExecutable("scx-race-lab", ["--locked"]);

    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe("count 2");
    expect(run.code).toBe(0);
  });

  for (const name of ["scx-hello", "scx-hello-solid"]) {
    test.skipIf(!SANITIZED)(
      `[race-reported] ${name} draws in a window without a report`,
      async () => {
        const run = await runExecutable(name, ["--frames", "5"], {}, TIMEOUT_MS);

        expect(run.stderr).not.toContain("ThreadSanitizer");
        expect(run.code, run.stderr).toBe(0);
      },
      TIMEOUT_MS,
    );
  }

  test.skipIf(!SANITIZED)(
    "[race-reported] the service bridge without one of its locks is reported, at the line that has none",
    async () => {
      const run = await LabRun.start("artifacts/e2e/race", DEFAULT_BACKEND, "calls", { env: { SCX_PLANT_BUG: "service-empty-unlocked" }, args: ["--exit-after-ms", "30000"] });

      await expect(run.ended(TIMEOUT_MS)).rejects.toThrow(/ThreadSanitizer: data race[\s\S]*Outbox::empty/u);
    },
    TIMEOUT_MS,
  );
});
