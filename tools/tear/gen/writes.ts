import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import { invalidArguments, validArguments } from "./shorthands.ts";
import type { Tables } from "./tables.ts";
import { invalidFor, validFor } from "./values.ts";
import type { Json } from "./values.ts";

/**
 * What the first rule writes: one entry at a time, to one element, as an app's own code would. An entry is a style key (a prop
 * of the schema that is not a string, a shorthand, a token's value under a key it fits) or an element prop (the string props,
 * which are set on the element and not in its style). A write is valid or invalid; every write carries the label of its target
 * and class, and a run requires that each label appeared (coverageLabels).
 */

export type Write = {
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
  readonly valid: Gen<Json>;
  readonly invalid: Gen<Json> | undefined;
};

function propTargets(tables: Tables): readonly Target[] {
  return tables.props.map((info) => ({
    label: `prop:${info.name}`,
    keys: [info.name],
    element: info.kind === "str",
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

/** Every label a complete run has to show: each prop and shorthand valid and invalid, and each token. */
export function coverageLabels(tables: Tables): readonly string[] {
  const labels = new Set<string>();

  for (const target of allTargets(tables)) {
    labels.add(`${target.label}:valid`);

    if (target.invalid !== undefined) labels.add(`${target.label}:invalid`);
  }

  return [...labels];
}

function writeOf(target: Target, key: string, valid: boolean, value: Json): Write {
  return { label: `${target.label}:${valid ? "valid" : "invalid"}`, valid, key, element: target.element, value };
}

function targetWrite(target: Target): Gen<Write> {
  const keys = gen.constantFrom(...target.keys);
  const valid = keys.flatMap((key) => target.valid.label(`${target.label}:valid`).map((value) => writeOf(target, key, true, value)));

  if (target.invalid === undefined) return valid;
  const refused = target.invalid;
  const invalid = keys.flatMap((key) => refused.label(`${target.label}:invalid`).map((value) => writeOf(target, key, false, value)));

  return gen.frequency([
    [2, valid],
    [3, invalid],
  ]);
}

/**
 * One valid style entry, for an app: any prop or shorthand that is not an element prop, or a token under a key that takes it. `only`
 * limits it to those style keys (the structural ones an app generator forces: clip, absolute, translate).
 */
export function styleEntryGen(tables: Tables, only?: readonly string[]): Gen<{ readonly key: string; readonly value: Json }> {
  const entries = allTargets(tables).flatMap((target) => {
    const keys = only === undefined ? target.keys : target.keys.filter((key) => only.includes(key));

    if (target.element || keys.length === 0) return [];

    return [gen.constantFrom(...keys).flatMap((key) => target.valid.map((value) => ({ key, value })))];
  });

  return gen.oneOf(entries);
}

/** One write to any target of the tables. */
export function writeGen(tables: Tables): Gen<Write> {
  const targets = allTargets(tables).map(targetWrite);

  return gen.oneOf<Write>(targets);
}

/** A short run of writes to one element: what an app does over its life, cut to a few steps. */
export function writesGen(tables: Tables): Gen<readonly Write[]> {
  return gen.array(writeGen(tables), { minLength: 1, maxLength: 12 });
}
