import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import { invalidArguments, validArguments } from "./shorthands.ts";
import { takes } from "./tables.ts";
import type { Tables } from "./tables.ts";
import { invalidFor, validFor } from "./values.ts";
import type { Json } from "./values.ts";

/**
 * What the first rule writes: one entry at a time, to one element, as an app's own code would. An entry is a style key (a prop
 * of the schema that is not an element prop, a shorthand, a token's value under a key it fits) or an element prop (set on the
 * element and not in its style). A write is valid or invalid; a good value on an element type its prop is not on is invalid
 * too. Every write carries the label of its target and class, and a run requires that each label appeared (coverageLabels).
 */

export type ElementName = "view" | "text" | "text_input";

export const ELEMENT_NAMES: readonly ElementName[] = ["view", "text", "text_input"];

export type Write = {
  /** The element written to; a write with none (the pins from before text_input) goes to the view. */
  readonly on?: ElementName;
  /** The label of the target and the class, such as "prop:width:valid". */
  readonly label: string;
  readonly valid: boolean;
  readonly key: string;
  /** True for a prop of the element (set with the prop's name), false for a style entry. */
  readonly element: boolean;
  readonly value: Json;
};

type Target = {
  readonly label: string;
  /** The style keys or element prop names a write of this target uses; a token fits several. */
  readonly keys: readonly string[];
  readonly element: boolean;
  /** A string prop: no style block holds it, so an app sets it on the element by name. */
  readonly text?: boolean;
  readonly valid: Gen<Json>;
  readonly invalid: Gen<Json> | undefined;
};

function propTargets(tables: Tables): readonly Target[] {
  return tables.props.map((info) => ({
    label: `prop:${info.name}`,
    keys: [info.name],
    element: info.element === true,
    text: info.kind === "str",
    valid: validFor(info, tables),
    invalid: invalidFor(info, tables),
  }));
}

function shorthandTargets(tables: Tables): readonly Target[] {
  return tables.shorthands.map((info) => ({
    label: `shorthand:${info.key}`,
    keys: [info.key],
    element: false,
    valid: validArguments(info, tables),
    invalid: invalidArguments(info, tables),
  }));
}

/** A token is a valid value by construction; it is written under each key that takes its kind. */
function tokenTargets(tables: Tables): readonly Target[] {
  const colorKeys = [...tables.props.filter((info) => info.kind === "color").map((info) => info.name), ...tables.shorthands.filter((info) => info.key === "color").map((info) => info.key)];
  const fontKeys = tables.shorthands.filter((info) => info.key === "font").map((info) => info.key);
  const colors = tables.colorTokens.map((token) => ({ label: `token:${token.name}`, keys: colorKeys, element: false, valid: gen.constant<Json>(token.value), invalid: undefined }));
  const fonts = tables.typeTokens.map((token) => ({ label: `token:${token.name}`, keys: fontKeys, element: false, valid: gen.constant<Json>(token.value), invalid: undefined }));

  return [...colors, ...fonts].filter((target) => target.keys.length > 0);
}

function allTargets(tables: Tables): readonly Target[] {
  return [...propTargets(tables), ...shorthandTargets(tables), ...tokenTargets(tables)];
}

function typesFor(tables: Tables, target: Target, key: string, allowed: boolean): readonly ElementName[] {
  return ELEMENT_NAMES.filter((type) => takes(tables, key, type, target.element) === allowed);
}

/** The keys of a prop target that some element type refuses. */
function refusedKeys(tables: Tables, target: Target): readonly string[] {
  return target.label.startsWith("prop:") ? target.keys.filter((key) => typesFor(tables, target, key, false).length > 0) : [];
}

/** Every label a complete run has to show: each prop and shorthand valid and invalid, each limited prop on a wrong type, and each token. */
export function coverageLabels(tables: Tables): readonly string[] {
  const labels = new Set<string>();

  for (const target of allTargets(tables)) {
    labels.add(`${target.label}:valid`);

    if (target.invalid !== undefined) labels.add(`${target.label}:invalid`);

    if (refusedKeys(tables, target).length > 0) labels.add(`${target.label}:wrong-type`);
  }

  return [...labels];
}

type Class = "valid" | "invalid" | "wrong-type";

function classWrite(tables: Tables, target: Target, keys: readonly string[], kind: Class, values: Gen<Json>): Gen<Write> {
  const label = `${target.label}:${kind}`;

  return gen.constantFrom(...keys).flatMap((key) =>
    gen.constantFrom(...typesFor(tables, target, key, kind !== "wrong-type")).flatMap((on) => values.label(label).map((value): Write => ({ label, valid: kind === "valid", key, element: target.element, value, on }))),
  );
}

function targetWrite(tables: Tables, target: Target): Gen<Write> {
  const valid = classWrite(tables, target, target.keys, "valid", target.valid);

  if (target.invalid === undefined) return valid;
  const invalid = classWrite(tables, target, target.keys, "invalid", target.invalid);
  const limited = refusedKeys(tables, target);
  const wrong: [number, Gen<Write>][] = limited.length === 0 ? [] : [[2, classWrite(tables, target, limited, "wrong-type", target.valid)]];

  return gen.frequency<Write>([[2, valid], [3, invalid], ...wrong]);
}

/**
 * One valid style entry, for an app: any prop or shorthand that is not an element prop or a string, or a token under a key that takes it. `only`
 * limits it to those style keys (the structural ones an app generator forces: clip, absolute, translate).
 */
export function styleEntryGen(tables: Tables, only?: readonly string[]): Gen<{ readonly key: string; readonly value: Json }> {
  const entries = allTargets(tables).flatMap((target) => {
    const keys = only === undefined ? target.keys : target.keys.filter((key) => only.includes(key));

    if (target.element || target.text === true || keys.length === 0) return [];

    return [gen.constantFrom(...keys).flatMap((key) => target.valid.map((value) => ({ key, value })))];
  });

  return gen.oneOf(entries);
}

/** One write to any target of the tables. */
export function writeGen(tables: Tables): Gen<Write> {
  const targets = allTargets(tables).map((target) => targetWrite(tables, target));

  return gen.oneOf<Write>(targets);
}

/** One valid prop an app sets by name: an element prop other than `key`, or a string prop of a style. */
export function elementEntryGen(tables: Tables): Gen<{ readonly key: string; readonly value: Json }> {
  return gen.oneOf(propTargets(tables).flatMap((target) => target.keys.filter((key) => (target.element || target.text === true) && key !== "key").map((key) => target.valid.map((value) => ({ key, value })))));
}

/** A short run of writes: what an app does over its life, cut to a few steps. */
export function writesGen(tables: Tables): Gen<readonly Write[]> {
  return gen.array(writeGen(tables), { minLength: 1, maxLength: 12 });
}
