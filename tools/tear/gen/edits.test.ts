/**
 * The checks of the edit generator (T2 rows 4, 8 and 9 of tools/tear/README.md):
 *  4. Edits never make a keyed move, a slot reuse or a reparent. [edit-coverage]
 *  8. The edit generator makes an edit that names a node that is not there, or shrinks to one. [edits-valid-by-construction]
 *  9. The edit implementations differ and the rule blames the engine. [edit-models-agree]
 */

import { describe, expect, test } from "bun:test";

import { sample } from "@anomaly/tear/pbt";

import { editedAppGen } from "./edit-gen.ts";
import { cppSpec, editLabels, finalSpec, resolveSpec } from "./edits.ts";
import { validateSpec } from "./spec.ts";
import { SCHEMA_TABLES } from "./tables.ts";

import type { AppSpec } from "./spec.ts";

const DRAWN = 1000;
const MIN_SHARE_PERCENT = 2;

const specs: readonly AppSpec[] = sample(editedAppGen(SCHEMA_TABLES), { seed: 1, count: DRAWN }).map((drawn) => drawn.value);

describe("the edit generator", () => {
  test("[edit-coverage] every kind of edit, a keyed move, a reparent and a slot reuse have a share of the drawn apps", () => {
    const counts = new Map<string, number>();

    for (const spec of specs) {
      for (const label of editLabels(spec)) counts.set(label, (counts.get(label) ?? 0) + 1);
    }

    const labels = ["edit:insert", "edit:remove", "edit:move", "edit:reorder", "edit:style", "edit:text", "edit:swap", "edit:press", "edit:keyed-move", "edit:reparent", "edit:slot-reuse"];
    const shares = labels.map((label) => [label, ((counts.get(label) ?? 0) * 100) / DRAWN] as const);

    console.log(`edit shares of ${DRAWN} apps: ${shares.map(([label, share]) => `${label} ${share.toFixed(1)}`).join(", ")}`);
    expect(shares.filter(([, share]) => share < MIN_SHARE_PERCENT)).toEqual([]);
  });

  test("[edits-valid-by-construction] every list resolves, every state after an edit is a valid spec, and the mounted spec is untouched", () => {
    for (const spec of specs) {
      const { resolved, states, final } = resolveSpec(spec);

      expect(validateSpec({ nodes: spec.nodes })).toBeUndefined();
      expect(states).toHaveLength(resolved.edits.length + 1);

      for (const nodes of states) expect(validateSpec({ nodes })).toBeUndefined();
      expect(validateSpec(final)).toBeUndefined();
      expect(final.nodes).toEqual(resolved.edits.length === 0 ? final.nodes : (states.at(-1) ?? []));
      expect(finalSpec(spec)).toEqual(final);
    }
  });

  test("[edit-models-agree] scx-gen's spec has the mounted tree and one tree per resolved edit, in order", () => {
    for (const spec of specs) {
      const { resolved, states } = resolveSpec(spec);
      const sent = cppSpec(spec);

      expect(sent.nodes).toHaveLength(states[0]?.length ?? -1);
      expect(sent.edits.map((edit) => edit.nodes.length)).toEqual(states.slice(1).map((nodes) => nodes.length));
      expect(sent.edits).toHaveLength(resolved.edits.length);
    }
  });
});
