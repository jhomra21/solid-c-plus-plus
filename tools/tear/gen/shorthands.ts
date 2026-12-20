import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";
import type { ShorthandInfo } from "../../../schema/generated/shorthands.ts";

import { propNamed } from "./tables.ts";
import type { Tables } from "./tables.ts";
import { invalidFor, validFor } from "./values.ts";
import type { Json } from "./values.ts";

/**
 * Arguments for one shorthand, from its row in schema/generated/shorthands.ts: a flag takes true or false, a value takes what the
 * prop it sets takes, a tuple takes an array with every argument that has no default, and an argument that feeds several props
 * through named fields (font) takes an object with one valid field for each. The invalid class changes one thing at a time: one
 * argument that is invalid for its prop, a tuple that is too short or too long, or a value of the wrong shape.
 */

const NOT_A_FLAG: readonly Json[] = [0, 1, "true", "", null, [], {}, Number.NaN];
const NOT_AN_ARRAY: readonly Json[] = [5, "ab", null, true, {}, { 0: 1, 1: 2 }];
const NOT_AN_OBJECT: readonly Json[] = [5, "x", null, true, [], [1, 2, 3]];

function sequence(gens: readonly Gen<Json>[]): Gen<readonly Json[]> {
  const [head, ...rest] = gens;

  if (head === undefined) return gen.constant<readonly Json[]>([]);

  return head.flatMap((first) => sequence(rest).map((others) => [first, ...others]));
}

type Feed = { readonly prop: string; readonly field: string | null };

/** The props a param feeds and, for a param that is an object, the field each one reads. */
function feedsOf(info: ShorthandInfo, param: number): readonly Feed[] {
  return info.sets.flatMap(([prop, source]) => ("param" in source && source.param === param ? [{ prop, field: source.field }] : []));
}

function toObject(names: readonly string[], values: readonly Json[], omit?: string): Json {
  const entries: (readonly [string, Json])[] = [];

  for (const [index, name] of names.entries()) {
    if (name !== omit) entries.push([name, values[index]]);
  }

  return Object.fromEntries(entries);
}

function fieldNames(feeds: readonly Feed[]): readonly string[] {
  return feeds.map((feed) => feed.field ?? "");
}

function objectOf(feeds: readonly Feed[], pick: (prop: string) => Gen<Json>, omit?: string): Gen<Json> {
  return sequence(feeds.map((feed) => pick(feed.prop))).map((values) => toObject(fieldNames(feeds), values, omit));
}

function firstProp(info: ShorthandInfo, feeds: readonly Feed[]): string {
  const first = feeds[0];

  if (first === undefined) throw new Error(`${info.key} has an argument that sets no prop`);

  return first.prop;
}

function validParam(info: ShorthandInfo, param: number, tables: Tables): Gen<Json> {
  const feeds = feedsOf(info, param);
  const pick = (prop: string): Gen<Json> => validFor(propNamed(tables, prop), tables);

  if (feeds.some((feed) => feed.field !== null)) return objectOf(feeds, pick);

  return pick(firstProp(info, feeds));
}

function invalidParam(info: ShorthandInfo, param: number, tables: Tables): Gen<Json> {
  const feeds = feedsOf(info, param);

  if (feeds.every((feed) => feed.field === null)) {
    return invalidFor(propNamed(tables, firstProp(info, feeds)), tables);
  }

  const valid = (prop: string): Gen<Json> => validFor(propNamed(tables, prop), tables);

  const wrongField = gen.int({ min: 0, max: feeds.length - 1 }).flatMap((bad) => {
    const parts = feeds.map((feed, index) => (index === bad ? invalidFor(propNamed(tables, feed.prop), tables) : valid(feed.prop)));

    return sequence(parts).map((values) => toObject(fieldNames(feeds), values));
  });

  const missingField = gen.constantFrom(...fieldNames(feeds)).flatMap((name) => objectOf(feeds, valid, name));

  return gen.oneOf<Json>([wrongField, missingField, gen.constantFrom(...NOT_AN_OBJECT)]);
}

function requiredCount(info: ShorthandInfo): number {
  return info.params.filter((param) => param.defaultValue === null).length;
}

function allParams(info: ShorthandInfo, tables: Tables, make: typeof validParam): readonly Gen<Json>[] {
  return info.params.map((_param, index) => make(info, index, tables));
}

function validTuple(info: ShorthandInfo, tables: Tables): Gen<Json> {
  const required = requiredCount(info);

  return gen.int({ min: required, max: info.params.length }).flatMap((count) => sequence(allParams(info, tables, validParam).slice(0, count)));
}

function invalidTuple(info: ShorthandInfo, tables: Tables): Gen<Json> {
  const required = requiredCount(info);
  const full = sequence(allParams(info, tables, validParam));

  const oneBad = gen.int({ min: 0, max: info.params.length - 1 }).flatMap((bad) => {
    const parts = info.params.map((_param, index) => (index === bad ? invalidParam(info, index, tables) : validParam(info, index, tables)));

    return sequence(parts);
  });

  const branches: Gen<Json>[] = [oneBad, full.map((args) => [...args, 0]), gen.constantFrom(...NOT_AN_ARRAY)];

  if (required > 0) branches.push(full.map((args) => args.slice(0, required - 1)));

  return gen.oneOf<Json>(branches);
}

/** Arguments the shorthand accepts. */
export function validArguments(info: ShorthandInfo, tables: Tables): Gen<Json> {
  if (info.arity === "flag") return gen.bool();

  return info.arity === "value" ? validParam(info, 0, tables) : validTuple(info, tables);
}

/** Arguments the shorthand must refuse at the call site. */
export function invalidArguments(info: ShorthandInfo, tables: Tables): Gen<Json> {
  if (info.arity === "flag") return gen.constantFrom(...NOT_A_FLAG);

  return info.arity === "value" ? invalidParam(info, 0, tables) : invalidTuple(info, tables);
}
