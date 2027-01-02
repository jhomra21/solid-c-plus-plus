/**
 * End-to-end test of layout after edits (D-67): scx-layout-fuzz edits random trees straight on the patched Yoga and compares each
 * with a fresh tree, bit for bit. It reaches what an app rarely does: more visits than a node keeps. The ways an
 * edited layout can differ are the rows E1 to E13 in tools/build/README.md; these are the ways this test can miss them:
 *
 *   1. The random cases of a commit miss a rare difference -> the cases that differ with an older patch also run, by number [known-cases].
 *   2. The generator changes, so those numbers name other cases and prove nothing -> whoever changes engine/headless/layout_case.cc
 *      builds the tool with the patch of 2c16321 and with that of f8cff21, sees this file fail, and takes new numbers from there.
 *   3. The deep trees stop passing the visit limit, or the limit is gone -> the most visits a node kept is the limit itself [visit-limit].
 *   4. The tool finds a difference and still exits 0, or runs no case -> the exit code and both counts are checked [equal].
 *   5. Text that wraps is marked as if it did not, and the tool sees no difference -> the planted bug makes cases differ [planted-mark].
 *   6. A bad command line is taken for a run -> exit code 2 and no report [usage].
 */
import { describe, expect, test } from "bun:test";

import { binary, DEFAULT_BACKEND } from "./js.ts";

const SEED = 1;
const CASES = 4000;
const DEEP_CASES = 25;

/** LayoutResults::MaxVisits in third_party/patches/yoga-exact-cache.patch. */
const MAX_VISITS = 256;

type Mode = { readonly text: "fixed" | "wrap" | "mixed"; readonly relink: 0 | 1; readonly known: readonly number[] };

type Report = { readonly cases: number; readonly differ: number; readonly mostVisits: number; readonly freshHash: string };

/** The known cases past the random ones. Those with fixed text differ with the patch of f8cff21, the others with that of 2c16321. */
const MODES: readonly Mode[] = [
  { text: "fixed", relink: 0, known: [4836] },
  { text: "fixed", relink: 1, known: [] },
  { text: "wrap", relink: 0, known: [13_063, 14_531, 17_662] },
  { text: "wrap", relink: 1, known: [6328, 7441, 8846] },
  { text: "mixed", relink: 0, known: [] },
  { text: "mixed", relink: 1, known: [6217, 6472, 7220] },
];

async function run(args: readonly string[], plant = ""): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn([binary("scx-layout-fuzz"), ...args], { env: { ...Bun.env, SCX_PLANT_BUG: plant }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, stdout, stderr };
}

async function fuzz(mode: Omit<Mode, "known">, first: number, cases: number, deep: 0 | 1 = 0): Promise<Report> {
  const flags = ["--seed", SEED, "--first", first, "--cases", cases, "--text", mode.text, "--relink", mode.relink, "--deep", deep];
  const result = await run(flags.map(String));

  expect({ code: result.code, stderr: result.stderr }).toEqual({ code: 0, stderr: "" });
  // SAFETY: scx-layout-fuzz writes one JSON object of the Report shape (engine/headless/layout_fuzz.cc).
  const report = JSON.parse(result.stdout) as Report;

  expect(report).toMatchObject({ cases, differ: 0 });

  return report;
}

describe("scx-layout-fuzz", () => {
  for (const mode of MODES) {
    const name = `${mode.text} text, ${mode.relink === 1 ? "children linked again and resized" : "styles only"}`;

    test(`[equal] ${name}: an edited tree equals a fresh one`, async () => {
      await fuzz(mode, 0, CASES);
    }, 60_000);

    for (const index of mode.known) {
      test(`[known-cases] ${name}: case ${index}, which differed before`, async () => {
        await fuzz(mode, index, 1);
      }, 60_000);
    }
  }

  for (const relink of [0, 1] as const) {
    test(`[visit-limit] trees nested so deep that a node passes the limit, relink ${relink}`, async () => {
      const report = await fuzz({ text: "mixed", relink }, 0, DEEP_CASES, 1);

      expect(report.mostVisits).toBe(MAX_VISITS);
    }, 60_000);
  }

  test("[planted-mark] the cases find text that wraps and is marked fixed-measure", async () => {
    // A release build has no planted bugs and runs as it always does.
    if (!DEFAULT_BACKEND.preset.includes("debug") && !DEFAULT_BACKEND.preset.includes("asan")) return;

    for (const { text, relink, known } of MODES.filter((mode) => mode.text === "wrap")) {
      for (const index of known) {
        const args = ["--seed", SEED, "--first", index, "--cases", 1, "--text", text, "--relink", relink].map(String);
        const result = await run(args, "fixed-measure-on-wrap");

        expect(result.code, `case ${index}: ${result.stderr}`).toBe(1);
        expect(result.stderr).toContain("in a fresh tree");
      }
    }
  }, 60_000);

  test("[usage] a bad command line is exit 2 and no report", async () => {
    for (const args of [[], ["--seed", "1"], ["--seed", "1", "--cases", "1", "--text", "other"], ["--seed", "1", "--cases", "1", "--deep", "2"]]) {
      const result = await run(args);

      expect({ code: result.code, stdout: result.stdout }).toEqual({ code: 2, stdout: "" });
      expect(result.stderr).toContain("usage: scx-layout-fuzz");
    }
  });
});
