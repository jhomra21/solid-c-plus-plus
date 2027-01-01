import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import { appGen, KEY_NAMES, tamedEntryGen, textGen } from "./app.ts";
import { EDIT_OPS } from "./edits.ts";
import type { EditOp, NodeInit, RawEdit } from "./edits.ts";
import { ELEMENT_OF, PRIMITIVES } from "./spec.ts";
import type { AppSpec } from "./spec.ts";
import { takes, withoutStrings } from "./tables.ts";
import type { Tables } from "./tables.ts";

/**
 * Edits for an app (tear T2): one to six raw edits, each an operation, three whole numbers that pick its nodes when it runs
 * (gen/edits.ts resolves them), and the leaf, style entry or text it carries. Raw numbers shrink toward 0 and the list shrinks by
 * dropping edits, so every shrunk app is a valid app with valid edits ([edits-valid-by-construction]).
 */

const WEIGHTS: Readonly<Record<Exclude<EditOp, "undo">, number>> = { insert: 3, remove: 3, move: 3, reorder: 3, style: 4, text: 2, swap: 2, press: 1, refused: 5 };

const SELECTOR = 24;

function leafGen(tables: Tables): Gen<NodeInit> {
  return gen
    .record({
      kind: gen.constantFrom(...PRIMITIVES),
      key: gen.frequency<string | undefined>([
        [1, gen.constant(undefined)],
        [2, gen.constantFrom(...KEY_NAMES)],
      ]),
      style: gen.array(tamedEntryGen(tables), { minLength: 0, maxLength: 2 }),
      text: textGen(),
    })
    .map(({ kind, key, style, text }) => {
      const base: NodeInit = { kind, style: style.filter((entry) => takes(tables, entry.key, ELEMENT_OF[kind], false)) };
      const keyed: NodeInit = key === undefined ? base : { ...base, key };

      return kind === "Text" ? { ...keyed, text } : keyed;
    });
}

function rawEditGen(tables: Tables): Gen<RawEdit> {
  const selector = gen.int({ min: 0, max: SELECTOR });

  return gen
    .record({
      op: gen.frequency<EditOp>(EDIT_OPS.map((op) => [WEIGHTS[op], gen.constant(op)] as const)),
      a: selector,
      b: selector,
      c: selector,
      node: leafGen(tables),
      entry: tamedEntryGen(tables),
      text: textGen(),
      flag: gen.bool(),
    });
}

/**
 * The C++ reconciler refuses two children with one key under one parent, so the apps of the edit rules have a key on at most one
 * node. (A key that moves with its node under a new parent is still covered: that is the keyed move.) The T1 rules keep their collisions.
 */
export function uniqueKeys(spec: AppSpec): AppSpec {
  let next = 0;
  const rename = <T extends { readonly key?: string }>(item: T): T => (item.key === undefined ? item : { ...item, key: `k${next++}` });

  return { nodes: spec.nodes.map(rename), edits: (spec.edits ?? []).map((raw) => (raw.node === undefined ? raw : { ...raw, node: rename(raw.node) })) };
}

/** An app and the edits that run after it mounted. scx-gen builds these too, so they hold no string prop but `key`. */
export function editedAppGen(all: Tables): Gen<AppSpec> {
  const tables = withoutStrings(all);

  return gen.record({ spec: appGen(tables), edits: gen.array(rawEditGen(tables), { minLength: 1, maxLength: 6 }) }).map(({ spec, edits }) => uniqueKeys({ ...spec, edits }));
}
