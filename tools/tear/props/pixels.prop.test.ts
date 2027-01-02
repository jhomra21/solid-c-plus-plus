/**
 * Rules: [retained-equals-full] and [clip-holds] over generated apps and edits, on the native hosts with a GPU adapter (D-63, T2).
 * The failure list is the T2 table of tools/tear/README.md, written before this file's code. The rows this file proves:
 *
 *  1. Pixel cases start a GPU each. [one-device]
 *  2. The "full repaint" snapshot reuses the kept frame. [path-honest]
 *  7. A pixel difference is driver noise. [same-process-exact]
 * 10. The retained snapshot has no kept frame. [retained-not-trivial]
 * 11. Small scenes never batch. [batch-forced]
 * 12. Generated pictures are blank. [non-blank-pictures]
 * 13. Culling on and off are equal because nothing is off the window. [culling-matters]
 * 14. The damage checking mode is off. [checking-mode-on]
 * 19. The clip rule compares pictures that differ for another reason. [clip-fixed-box]
 */


import { collect, gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { editedAppGen } from "../gen/edit-gen.ts";
import { paintLabels, paintAppGen } from "../gen/paint-gen.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { killStrays } from "../hosts/native.ts";
import { PIXEL_VIEWPORT, pixelFrames } from "../hosts/pixels.ts";
import { visible } from "./visible.ts";
import { assertShares, failure, NATIVE_HERE, ONE_NODE, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

import type { AppSpec, NodeSpec } from "../gen/spec.ts";
import type { Frames } from "../hosts/pixels.ts";

/** A snapshot case is slow by nature (a CI runner draws on a software adapter), so the slow-case check is off and shrinking stops after 60 trials (each costs a whole case). Pixel cases a commit runs: one snapshot costs ~0.15 s in the debug build (see artifacts/tear/t2/cost.json), a case of up to 8 snapshots about 1 s. */
registerProfile("pixels", { maxRuns: 20, maxShrinkTrials: 60, slowCaseMs: null, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

/** Twice the cases for the rule whose apps are half general and half repaint apps (gen/paint-gen.ts). */
registerProfile("repaint", { maxRuns: 40, maxShrinkTrials: 60, slowCaseMs: null, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

let blank: Promise<string> | undefined;

function blankHash(): Promise<string> {
  blank ??= pixelFrames(ONE_NODE).then((frames) => frames.cold.sha256, () => "");

  return blank;
}

/** The frames of one app. The engine's own damage check (SCX_DAMAGE_CHECK) refuses a frame whose retained paint is wrong: that is the rule failing. */
async function framesOf(rule: string, spec: AppSpec): Promise<Frames | undefined> {
  if (!NATIVE_HERE) return undefined;

  try {
    return await pixelFrames(spec);
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);

    // A machine with no GPU adapter cannot take a snapshot; that is a skip, counted and printed, not a failure of the engine.
    if (message.includes("no GPU adapter")) {
      skipped.count += 1;

      return undefined;
    }

    throw failure(rule, spec, message);
  }
}

const skipped = { count: 0 };

function describe(frames: Frames): string {
  const path = (snap: Frames["cold"]): string => snap.damage + "/" + snap.batch + (snap.kept ? "/kept" : "");

  return "paths: " + frames.kept.map(path).join(", ") + "; cold " + path(frames.cold) + "; no culling " + path(frames.noCull);
}

/**
 * What the cases of this file saw. The runner keeps drawing cases until a coverage share is met, and a pixel case costs a second, so
 * the shares are checked here after the 20 cases instead: pictures that are not blank, and cases that ran the retained path.
 */
const tally = { cases: 0, drawn: 0, retained: 0, snaps: 0, snapMs: 0 };

const TALLY = tallyOf([
  ["primitive:Text", 20],
  ["edit:style", 10],
  ["edit:remove", 5],
  ["paint:parent-opacity", 3],
  ["paint:clip-radius", 3],
  ["paint:bounds", 3],
  ["paint:text", 3],
  ["paint:restack", 3],
  ["paint:many", 3],
]);

/** The picture the retained path kept equals the picture a full repaint makes, and culling off changes none of it. */
propTest(
  "retained-equals-full",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "repaint" },
  over(gen.frequency<AppSpec>([[1, editedAppGen(SCHEMA_TABLES).map(visible)], [1, paintAppGen()]]), TALLY, async (spec) => {
    const frames = await framesOf("retained-equals-full", spec);

    if (frames === undefined) return;
    tally.cases += 1;
    tally.snapMs += frames.snapMs;
    tally.snaps += frames.kept.length + 2;
    const last = frames.kept.at(-1);

    if (last === undefined) throw new Error("no frame");
    collect("path:" + last.damage);
    collect("batch:" + last.batch);
    tally.retained += frames.kept.filter((snap) => snap.kept && snap.damage === "incremental").length > 0 ? 1 : 0;

    if (last.sha256 !== (await blankHash())) tally.drawn += 1;
    const problems: string[] = [];

    if (frames.cold.damage === "incremental" || frames.cold.kept) problems.push("the cold snapshot did not repaint everything (" + describe(frames) + ")");

    if (last.sha256 !== frames.cold.sha256) problems.push("the retained picture is not the full one");

    if (frames.noCull.sha256 !== frames.cold.sha256) problems.push("culling off changes the picture");

    if (problems.length > 0) throw failure("retained-equals-full", spec, problems.join("; ") + " (" + describe(frames) + ")");
  }, paintLabels),
);

/** A clipped box of fixed size, a Text hanging out of its right side. More of the same text past the edge is more of the same picture. */
function clipped(inside: number, boxWidth: number, extra: number, letter: string): AppSpec {
  const root: NodeSpec = { parent: -1, kind: "View", style: [] };
  const box: NodeSpec = { parent: 0, kind: "View", style: [{ key: "clip", value: true }, { key: "width", value: boxWidth }, { key: "height", value: 40 }, { key: "fill", value: "#223344" }] };

  const text: NodeSpec = {
    parent: 1,
    kind: "Text",
    text: letter.repeat(6 + extra),
    style: [{ key: "positionType", value: "absolute" }, { key: "left", value: boxWidth - inside }, { key: "top", value: 4 }, { key: "textColor", value: "#ffffff" }],
    // Text that wraps would put the extra letters on a line of their own, which can be seen.
    props: [{ key: "textWrap", value: "none" }],
  };

  return { nodes: [root, box, text] };
}

propTest(
  "clip-holds",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "pixels" },
  property(
    gen.record({ inside: gen.int({ min: 8, max: 40 }), boxWidth: gen.int({ min: 60, max: 160 }), more: gen.int({ min: 1, max: 8 }), letter: gen.constantFrom("W", "M", "H") }),
    async ({ inside, boxWidth, more, letter }) => {
      const near = await framesOf("clip-holds", clipped(inside, boxWidth, 0, letter));
      const far = await framesOf("clip-holds", clipped(inside, boxWidth, more, letter));

      if (near === undefined || far === undefined) return;

      if (near.cold.sha256 !== far.cold.sha256) {
        throw failure("clip-holds", clipped(inside, boxWidth, more, letter), "the text past the clipped box's edge changed the picture (" + describe(far) + ")");
      }
    },
  ),
);

afterAll(() => {
  console.log("pixel rules: " + (NATIVE_HERE ? "" : "SKIPPED, no native build; ") + String(skipped.count) + " cases skipped for no GPU adapter");
  assertShares("pixel rules", TALLY);
  const report = { platform: process.platform, pixelCases: tally.cases, snapshots: tally.snaps, snapMs: Math.round(tally.snapMs), msPerSnapshot: Math.round(tally.snapMs / Math.max(1, tally.snaps)), picturesNotBlank: tally.drawn, casesWithKeptIncremental: tally.retained, viewport: PIXEL_VIEWPORT };

  if (tally.cases >= 20) {
    mkdirSync(join("artifacts", "tear", "t2"), { recursive: true });
    writeFileSync(join("artifacts", "tear", "t2", "cost.json"), JSON.stringify(report, null, 2) + "\n");
    console.log("pixel cost: " + JSON.stringify(report));
    expect(tally.drawn / tally.cases, "share of cases with a picture that is not blank").toBeGreaterThanOrEqual(0.5);
    expect(tally.retained / tally.cases, "share of cases whose frames include a kept incremental one").toBeGreaterThanOrEqual(0.3);
  }

  expect(killStrays()).toEqual([]);
});
