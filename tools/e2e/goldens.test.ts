/**
 * Goldens for hello, the reconcile lab and the 5,000-node scene (Phase 1 M5, D-57 Q5): every picture is checked with the shared
 * tolerance of golden.ts against a checked-in image made on the hardware adapter, on the hardware adapter and on WARP. Paint-lab's
 * own goldens (which hold the clip and transform scenes of M3) use the same helper.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. A picture changes with no one meaning it to -> its golden differs by more than 2 levels in more than 0.5% of the pixels.
 *  2. WARP and the hardware adapter draw a scene differently in a way that is not rounding -> the WARP run fails against the hardware golden.
 *  3. A second run on one machine is not the same picture -> expectIdentical, byte for byte, on the adapter of the run.
 *  4. The tolerance helper accepts too much or too little -> its own cases: a one-level change on every pixel passes, three levels on 1% does not.
 *  5. The tapped hello is not the "on" scene -> the after-tap snapshot of tap.json is checked against the golden of --scene on.
 *  6. Run batching (batch.h) changes a picture -> the 5,000-node golden was made with batching off and is checked with it on.
 *  7. A kept batch is patched or reused and draws another picture than a fresh process would -> hello after its tap, with batching forced on
 *     (a fill patched, the knob rebuilt) and off, is identical, byte for byte, to a fresh process started in that state.
 *
 * Goldens: tools/e2e/fixtures/{hello,reconcile-lab,bench-static}/. SCX_UPDATE_GOLDENS=1 rewrites them from the hardware adapter.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, runExecutable, SCENARIOS } from "./examples.ts";
import { compareToGolden, expectGolden, expectIdentical, goldenName, LEVELS, SHARE, writeReport } from "./golden.ts";

import type { GoldenDiff } from "./golden.ts";
import type { Image } from "./png.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "goldens");
const FIXTURES = join("tools", "e2e", "fixtures");
const TIMEOUT_MS = 90_000;
const SCALES = [1, 2] as const;

type Case = { readonly executable: string; readonly directory: string; readonly scene: string | undefined; readonly scale: number };

const CASES: readonly Case[] = [
  ...SCALES.flatMap((scale) => ["off", "on"].map((scene) => ({ executable: "scx-hello", directory: "hello", scene, scale }))),
  ...["text", "text@2", "reorder-keyed@2", "covered", "retype@2"].map((scene) => ({ executable: "scx-reconcile-lab", directory: "reconcile-lab", scene, scale: 1 })),
  { executable: "scx-reconcile-lab", directory: "reconcile-lab", scene: "text@2", scale: 2 },
  { executable: "scx-bench-static", directory: "bench-static", scene: undefined, scale: 1 },
];

mkdirSync(ARTIFACT_DIR, { recursive: true });

async function snap(slug: string, environment: Readonly<Record<string, string>>, entry: Case, tag: string): Promise<string> {
  const name = entry.scene ?? "scene";
  const path = join(ARTIFACT_DIR, `${slug}-${entry.directory}-${tag}-${goldenName(name, entry.scale)}`);
  const scene = entry.scene === undefined ? [] : ["--scene", entry.scene];
  const run = await runExecutable(entry.executable, [...scene, "--scale", String(entry.scale), "--snap", path], environment);

  expect(run.code, run.stderr).toBe(0);
  expect(run.stderr.toLowerCase()).not.toContain("gpu error");

  return path;
}

function flat(value: number, level: number): Image {
  return { width: 100, height: 100, rgba: new Uint8Array(100 * 100 * 4).fill(level + value) };
}

describe("[tolerance] the shared helper", () => {
  test("a one-level change on every pixel passes, three levels on every pixel and two on none do not", () => {
    expect(compareToGolden(flat(1, 100), flat(0, 100)).share).toBe(0);
    expect(compareToGolden(flat(2, 100), flat(0, 100)).share).toBe(0);
    expect(compareToGolden(flat(3, 100), flat(0, 100)).share).toBe(1);
    expect(LEVELS).toBe(2);
    expect(SHARE).toBe(0.005);
  });

  test("0.5% of the pixels may differ and 0.6% may not", () => {
    const golden = flat(0, 100);
    const actual = flat(0, 100);

    for (let pixel = 0; pixel < 50; pixel += 1) actual.rgba[pixel * 4] = 200;
    expect(compareToGolden(actual, golden).share).toBeLessThanOrEqual(SHARE);

    for (let pixel = 0; pixel < 60; pixel += 1) actual.rgba[pixel * 4] = 200;
    expect(compareToGolden(actual, golden).share).toBeGreaterThan(SHARE);
  });
});

describe("[golden] hello, the reconcile lab and the 5,000-node scene against the checked-in pictures", () => {
  const report: Record<string, GoldenDiff> = {};

  for (const scenario of SCENARIOS) {
    for (const entry of CASES) {
      const label = `${scenario.slug} ${entry.directory} ${entry.scene ?? "scene"} x${entry.scale}`;

      test(label, async () => {
        const first = await snap(scenario.slug, scenario.environment, entry, "a");
        const second = await snap(scenario.slug, scenario.environment, entry, "b");
        const golden = join(FIXTURES, entry.directory, goldenName(entry.scene ?? "scene", entry.scale));

        report[label] = expectGolden(first, golden, scenario === PRIMARY, label);
        writeReport(join(ARTIFACT_DIR, "golden-diff.json"), report);
        expectIdentical(first, second, label);
      }, TIMEOUT_MS);
    }
  }

  test("[batch-reuse] the picture after the tap, with the batch kept from the frame before, is a fresh process's, batching on and off", async () => {
    mkdirSync(join("artifacts", "e2e", "hello-script"), { recursive: true });

    for (const mode of ["on", "off"]) {
      const environment = { ...PRIMARY.environment, SCX_BATCH: mode };
      const run = await runExecutable("scx-hello", ["--script", join(FIXTURES, "hello-script", "tap.json")], environment);
      const fresh = join(ARTIFACT_DIR, `batch-${mode}-fresh-on.png`);

      expect(run.code, run.stderr).toBe(0);
      expect((await runExecutable("scx-hello", ["--scene", "on", "--snap", fresh], environment)).code).toBe(0);
      expectIdentical(join("artifacts", "e2e", "hello-script", "after.png"), fresh, `tapped hello, batching ${mode}`);
    }
  }, TIMEOUT_MS);

  test("the picture after the tap of hello-script is the golden of --scene on", async () => {
    mkdirSync(join("artifacts", "e2e", "hello-script"), { recursive: true });
    const run = await runExecutable("scx-hello", ["--script", join(FIXTURES, "hello-script", "tap.json")], PRIMARY.environment);

    expect(run.code, run.stderr).toBe(0);
    expectGolden(join("artifacts", "e2e", "hello-script", "after.png"), join(FIXTURES, "hello", goldenName("on", 1)), false, "tapped hello");
  }, TIMEOUT_MS);
});
