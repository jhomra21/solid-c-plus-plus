import { propTest } from "@anomaly/tear/pbt/bun";
import { property } from "@anomaly/tear/pbt";

import type { Property } from "@anomaly/tear/pbt";

import { SCHEMA_TABLES } from "../gen/tables.ts";
import { coverageLabels, writesGen } from "../gen/writes.ts";
import { openScene } from "../hosts/scene.ts";

import type { Scene } from "../hosts/scene.ts";
import type { Write } from "../gen/writes.ts";

/**
 * Rules: [invalid-stops-at-call-site] and [valid-writes-apply] (D-61 Q5, D-63). A value is checked in JS where the app sets it:
 * an invalid one throws there and never reaches the engine; a valid one is accepted and applied with no engine refusal. The
 * writes are generated from schema/generated and @scx/tokens (tools/tear/gen), one run of up to 12 on one element, in-process on
 * the WebAssembly module (tools/tear/hosts/scene.ts).
 *
 * How the setup of this test can go wrong (the T0 list of tools/tear/README.md), and the check for each:
 *  1. tear works on one machine and not on another. [tear-everywhere]  The same file passes, fails on its plant and replays on each OS in CI.
 *  2. The launcher needs Node. [bun-launcher]  run.ts calls `bunx --bun tear`; this file runs under `bun test`.
 *  3. A tear release changes tokens or the API. [exact-pin]  package.json pins @anomaly/tear 0.4.0.
 *  4. Our lint rules do not fit tear's API. [lint-clean]  This file passes `bun run lint` with no suppression and no cast.
 *  5. The test checks nothing. [plant-required]  `bun run test:tear:plant` plants a bug for each rule here and requires its failure.
 *  6. The generator misses a prop. [coverage-names-all]  Every label of coverageLabels() is a `.cover(label, 0)` of its rule below.
 *  7. tear exits 2 or 3 and CI reads a pass. [exit-codes]  tools/tear/run.ts fails on every code but 0.
 *  8. Failure files are committed or lost. [failure-files]  .tear-failures/ is ignored; CI uploads it on failure.
 */

const SEED = 1n;

/** The nightly profile runs 1,000 cases and a run to PBT_MAX_RUNS can run more: bun test's 5 s default would end it. */
const TIMEOUT_MS = 900_000;

/** The first thing the rule says, so tear's failure and the plant script name the rule. */
function failure(rule: string, write: Write, what: string): Error {
  return new Error(`${rule}: ${write.key} = ${Bun.inspect(write.value)} (${write.element ? "element prop" : "style entry"} of <${write.on ?? "view"}>): ${what}`);
}

function attempt(scene: Scene, write: Write): Error | undefined {
  try {
    scene.write(write);
  } catch (thrown) {
    return thrown instanceof Error ? thrown : new Error(String(thrown));
  }

  return undefined;
}

function sameCursor(left: readonly [number, number], right: readonly [number, number]): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

function checkInvalid(scene: Scene, write: Write): void {
  const rule = "invalid-stops-at-call-site";
  const hash = scene.treeHash();
  const cursor = scene.cursor();
  const thrown = attempt(scene, write);

  if (thrown === undefined) throw failure(rule, write, "the write was accepted and went on to the engine");

  if (!sameCursor(cursor, scene.cursor())) throw failure(rule, write, `it threw (${thrown.message}) after an op was written`);
  const outcome = scene.settle();

  if (outcome.refused) throw failure(rule, write, `the engine refused a batch: ${outcome.reason} ${outcome.detail}`);

  if (scene.treeHash() !== hash) throw failure(rule, write, "the tree changed");

  if (!scene.probe()) throw failure(rule, write, "the next valid write did not work");
}

function checkValid(scene: Scene, write: Write): void {
  const rule = "valid-writes-apply";
  const thrown = attempt(scene, write);

  if (thrown !== undefined) throw failure(rule, write, `a valid value threw: ${thrown.message}`);
  const outcome = scene.settle();

  if (outcome.refused) throw failure(rule, write, `the engine refused a batch: ${outcome.reason} ${outcome.detail}`);
}

/** Runs every write on fresh elements; `check` asserts the writes of its class and the others are run as setup. */
async function run(writes: readonly Write[], valid: boolean): Promise<void> {
  const scene = await openScene();

  try {
    for (const write of writes) {
      if (write.valid !== valid) {
        attempt(scene, write);
        scene.settle();
      } else if (valid) {
        checkValid(scene, write);
      } else {
        checkInvalid(scene, write);
      }
    }
  } finally {
    scene.dispose();
  }
}

function covering(rule: "valid" | "invalid"): readonly string[] {
  return coverageLabels(SCHEMA_TABLES).filter((label) => label.endsWith(`:${rule}`) || (rule === "invalid" && label.endsWith(":wrong-type")) || (rule === "valid" && label.startsWith("token:")));
}

function withCoverage(labels: readonly string[], base: Property<[readonly Write[]], Promise<void>>): Property<[readonly Write[]], Promise<void>> {
  let covered = base;

  for (const label of labels) covered = covered.cover(label, 0);

  return covered;
}

propTest(
  "invalid-stops-at-call-site",
  { seed: SEED, timeout: TIMEOUT_MS },
  withCoverage(
    covering("invalid"),
    property(writesGen(SCHEMA_TABLES), (writes) => run(writes, false))
      // Found by this rule: an element's enum prop took an array of one name, as a style entry cannot (props.ts, enumBits).
      .example([[{ label: "prop:textWrap:invalid", valid: false, key: "textWrap", element: true, value: ["none"], on: "text" }]])
      // Found by this rule: an invalid entry after a valid style threw after the writer had already written an unset (props.ts).
      .example([
        [
          { label: "shorthand:size:valid", valid: true, key: "size", element: false, value: [0, 0] },
          { label: "prop:width:invalid", valid: false, key: "width", element: false, value: Number.NaN },
        ],
      ])
      // Found by this rule: a number the float32 of a batch cannot hold (the engine's range for no limit is 1e30) was accepted.
      .example([[{ label: "prop:width:invalid", valid: false, key: "width", element: false, value: 6.805646932770577e38 }]])
      // Found by review in T1 and now generated: an integer color outside 0 to 2^32 - 1 was wrapped by `>>> 0`.
      .example([[{ label: "prop:fill:invalid", valid: false, key: "fill", element: false, value: 4294967296 }]])
      .example([[{ label: "prop:fill:invalid", valid: false, key: "fill", element: false, value: -1 }]])
      // Found by this rule: a u32 prop took a fraction and wrote its floor.
      .example([[{ label: "prop:clip:invalid", valid: false, key: "clip", element: false, value: 0.5 }]]),
  ),
);

propTest(
  "valid-writes-apply",
  { seed: SEED, timeout: TIMEOUT_MS },
  withCoverage(covering("valid"), property(writesGen(SCHEMA_TABLES), (writes) => run(writes, true))),
);
