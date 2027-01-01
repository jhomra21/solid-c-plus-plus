/**
 * Rules: [edits-equal-fresh], [nothing-left-behind] and [backends-agree] with edits, over generated apps and generated edits
 * (D-63, T2). The failure list is the T2 table of tools/tear/README.md (rows 1 to 24), written before this file's code. The rows
 * this file proves:
 *
 *  4. Edits never make a keyed move, a slot reuse or a reparent. [edit-coverage]
 *  5. The "fresh" engine shares state with the one under test. [fresh-is-fresh]
 *  6. scx-gen and gen-app read the spec differently. [one-schema]
 *  8. The edit generator makes an edit that names a node that is not there. [edits-valid-by-construction]
 *  9. The edit implementations differ and the rule blames the engine. [edit-models-agree]
 * 20. nothing-left-behind counts nothing. [left-behind-counts]
 * 21. Spec text reaches scx-gen changed. [text-transport-cpp]
 * 22. A tear step goes over its time. [step-times]
 * 23. A plant is caught by the wrong rule or by none. [plants-t2]
 */


import { registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";

import { gen } from "@anomaly/tear/pbt";

import { appGen } from "../gen/app.ts";
import { withoutStrings } from "../gen/tables.ts";
import { editedAppGen, uniqueKeys } from "../gen/edit-gen.ts";
import type { RawEdit } from "../gen/edits.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { killStrays } from "../hosts/native.ts";
import { normalized, observeEditsShared, sidesAvailable } from "../hosts/observe.ts";
import type { Edited } from "../hosts/observe.ts";

import type { AppSpec } from "../gen/spec.ts";
import { BASELINE_OF_EARLIER_LAYOUT } from "../pins/baseline-of-earlier-layout.ts";
import { DESTROYED_CHILD_KEEPS_SIZE } from "../pins/destroyed-child-keeps-size.ts";
import { FLEX_BASIS_AFTER_CACHED_MEASURE } from "../pins/flex-basis-after-cached-measure.ts";
import { SIZE_WITHIN_YOGA_TOLERANCE } from "../pins/size-within-yoga-tolerance.ts";
import { STALE_FLEX_BASIS } from "../pins/stale-flex-basis.ts";
import { TEXT_MAX_BELOW_MIN } from "../pins/text-max-below-min.ts";
import { assertShares, failure, ONE_NODE, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

/** The edit rules run 40 apps a commit: each is run on every side twice (edited, and fresh), so a case costs about a native start per side. */
registerProfile("edits", { maxRuns: 25, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const SIDES = sidesAvailable();

console.log("edit rules: sides wasm" + SIDES.native.map((name) => ", native-" + name).join("") + (SIDES.native.length > 0 ? ", gen (scx-gen)" : "") + SIDES.missing.map((reason) => "; NATIVE MISSING: " + reason).join(""));

/** Low shares: a share is proven on a run count that grows with it, and a case costs a start of three sides. */
const TALLY = tallyOf([
  ["edit:keyed-move", 5],
  ["edit:reparent", 1],
  ["edit:slot-reuse", 1],
  ["edit:refused-cycle", 3],
  ["edit:refused-anchor", 3],
  ["edit:refused-dead", 5],
  ["edit:remove", 5],
  ["primitive:Text", 20],
]);

const ROUND_TRIP = tallyOf([["edit:insert", 100]]);

function fail(rule: string, spec: AppSpec, side: Edited, what: string): never {
  throw failure(rule, spec, side.name + ": " + what);
}

function editedApps(check: (spec: AppSpec) => Promise<void>) {
  return over(editedAppGen(SCHEMA_TABLES), TALLY, check, () => [], ONE_NODE, [DESTROYED_CHILD_KEEPS_SIZE, SIZE_WITHIN_YOGA_TOLERANCE, STALE_FLEX_BASIS, FLEX_BASIS_AFTER_CACHED_MEASURE, BASELINE_OF_EARLIER_LAYOUT, TEXT_MAX_BELOW_MIN]);
}

propTest(
  "edits-equal-fresh",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "edits" },
  editedApps(async (spec) => {
    for (const side of await observeEditsShared(spec)) {
      const [first] = side.problems;

      if (first !== undefined) fail("edits-equal-fresh", spec, side, first);

      // Ids differ (the edited app made nodes the fresh one did not), so the trees are compared without them.
      if (normalized(side.edited) !== normalized(side.fresh)) fail("edits-equal-fresh", spec, side, "the tree after the edits is not the tree of a fresh mount of the same app");
    }
  }),
);

propTest(
  "backends-agree-cpp",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "edits" },
  editedApps(async (spec) => {
    const sides = await observeEditsShared(spec);
    const reference = sides.find((side) => side.name.startsWith("native-"));
    const cpp = sides.find((side) => side.name === "gen");

    if (reference === undefined || cpp === undefined) return;

    // The ids are not the same: Solid makes a parent before its children and the builder after them.
    if (normalized(reference.edited) !== normalized(cpp.edited)) fail("backends-agree-cpp", spec, cpp, "its tree differs from " + reference.name + "'s (ids and empty text nodes aside)");

    if (normalized(reference.fresh) !== normalized(cpp.fresh)) fail("backends-agree-cpp", spec, cpp, "a fresh mount differs from " + reference.name + "'s (ids and empty text nodes aside)");
  }),
);

const LEAF_STYLE: RawEdit["entry"] = undefined;

/** An app, then inserts into it, then as many undos: the app is where it started, and nothing may be left of what came and went. */
function roundTripGen() {
  const insert = gen
    .record({ a: gen.int({ min: 0, max: 24 }), b: gen.int({ min: 0, max: 24 }), kind: gen.constantFrom("View", "Text", "Pressable", "TextInput" as const) })
    .map(
      ({ a, b, kind }): RawEdit => ({ op: "insert", a, b, c: 0, node: kind === "Text" ? { kind, style: [], text: "t" } : { kind, style: [] }, entry: LEAF_STYLE }),
    );

  return gen.record({ spec: appGen(withoutStrings(SCHEMA_TABLES)), inserts: gen.array(insert, { minLength: 1, maxLength: 4 }) }).map(({ spec, inserts }): AppSpec => {
    const undo: RawEdit = { op: "undo", a: 0, b: 0, c: 0 };

    return uniqueKeys({ nodes: spec.nodes, edits: [...inserts, ...inserts.map(() => undo)] });
  });
}

propTest(
  "nothing-left-behind",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "edits" },
  over(roundTripGen(), ROUND_TRIP, async (spec) => {
    for (const side of await observeEditsShared(spec)) {
      if (side.name === "wasm") continue;
      const [first] = side.problems;

      if (first !== undefined) fail("nothing-left-behind", spec, side, first);

      for (const name of ["nodes", "timers", "listeners", "handlers"] as const) {
        if (side.counts[name] !== side.freshCounts[name]) fail("nothing-left-behind", spec, side, "after the inserts and their removal " + name + " is " + String(side.counts[name]) + ", at the start it was " + String(side.freshCounts[name]));
      }

      if (normalized(side.edited) !== normalized(side.fresh)) fail("nothing-left-behind", spec, side, "the tree after the round trip is not the tree it started as");
    }
  }, () => [], null),
);

afterAll(() => {
  assertShares("edit rules", TALLY);
  assertShares("round trips", ROUND_TRIP);
  expect(killStrays()).toEqual([]);
});
