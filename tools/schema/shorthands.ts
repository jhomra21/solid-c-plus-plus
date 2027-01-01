import { readFileSync } from "node:fs";
import { join } from "node:path";

import { camel } from "./model.ts";

import type { PropDef, PropsFile } from "./model.ts";

export type ParamDef = { readonly name: string; readonly type: string; readonly default?: number };

export type RecordDef = { readonly cpp: string; readonly header: string; readonly doc: string; readonly fields: readonly ParamDef[] };

/** An example argument as the file writes it. */
export type ExampleJson = number | string | boolean | readonly ExampleJson[] | Readonly<Record<string, number>>;

export type ShorthandJson = {
  readonly name: string;
  readonly doc: string;
  readonly params: readonly ParamDef[];
  readonly sets: readonly (readonly [string, number | string])[];
  readonly example: ExampleJson;
};

export type ShorthandsFile = {
  readonly schema: number;
  readonly records: Readonly<Record<string, RecordDef>>;
  readonly shorthands: readonly ShorthandJson[];
};

/** Where a set's value comes from: a constant, or a param (and a field of it, for a record). */
export type Source = { readonly value: number | string } | { readonly param: number; readonly field: string | null };

/** One argument of an example call: a number, a color or enum name, or the fields of a record. */
export type ExampleArg = number | string | Readonly<Record<string, number>>;

export type Shorthand = {
  readonly name: string;
  readonly doc: string;
  readonly params: readonly ParamDef[];
  readonly sets: readonly { readonly prop: PropDef; readonly source: Source }[];
  readonly example: ExampleJson;
  /** The arguments of the example call, one per param. */
  readonly args: readonly ExampleArg[];
};

export type Shorthands = { readonly records: Readonly<Record<string, RecordDef>>; readonly list: readonly Shorthand[] };

const NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/u;

function fail(message: string): never {
  throw new Error("shorthands: " + message);
}

type Loose = ExampleJson | undefined;

const isNumber = (value: Loose): value is number => Number(value) === value && Number.isFinite(value);
const isString = (value: Loose): value is string => String(value) === value;
const isObject = (value: Loose): value is Readonly<Record<string, number>> => Object(value) === value && !Array.isArray(value);

function checkParams(shorthand: ShorthandJson, types: ReadonlySet<string>): void {
  const names = new Set<string>();
  let defaulted = false;

  for (const param of shorthand.params) {
    if (!NAME_PATTERN.test(param.name)) fail(shorthand.name + ": param '" + param.name + "' is not snake_case");

    if (names.has(param.name)) fail(shorthand.name + ": duplicate param " + param.name);
    names.add(param.name);

    if (!types.has(param.type)) fail(shorthand.name + ": param " + param.name + " has unknown type " + param.type);

    if (param.default !== undefined && param.type !== "f32") fail(shorthand.name + ": only an f32 param has a default");

    if (param.default === undefined && defaulted) fail(shorthand.name + ": a param without a default follows one with a default");
    defaulted ||= param.default !== undefined;
  }
}

type Parsed = { readonly source: Source; readonly type: string | undefined };

function parseSource(shorthand: ShorthandJson, value: number | string, file: ShorthandsFile): Parsed {
  if (isNumber(value) || !value.startsWith("$")) return { source: { value }, type: undefined } satisfies Parsed;
  const [paramName, field, extra] = value.slice(1).split(".");
  const index = shorthand.params.findIndex((candidate) => candidate.name === paramName);
  const param = shorthand.params[index];

  if (param === undefined || extra !== undefined) fail(shorthand.name + ": " + value + " names no param");

  if (field === undefined) return { source: { param: index, field: null }, type: param.type } satisfies Parsed;
  const entry = file.records[param.type]?.fields.find((candidate) => candidate.name === field);

  if (entry === undefined) fail(shorthand.name + ": " + value + " names no field");

  return { source: { param: index, field }, type: entry.type } satisfies Parsed;
}

function checkEnumSet(where: string, prop: PropDef, source: Source, type: string | undefined, props: PropsFile): void {
  const values = props.enums[prop.enum ?? ""] ?? [];

  if ("value" in source ? !values.includes(String(source.value)) : type !== prop.enum) fail(where + " takes the enum " + String(prop.enum));
}

function checkSet(shorthand: ShorthandJson, prop: PropDef, parsed: Parsed, props: PropsFile): void {
  const where = shorthand.name + ": " + prop.name;
  const { source, type } = parsed;

  if (prop.element === true) fail(where + " is an element prop, which a style cannot set");

  if (prop.kind === "str") fail(where + " is a string prop, which a shorthand cannot set");

  if (prop.kind === "enum") return checkEnumSet(where, prop, source, type, props);

  const wanted = prop.kind === "color" ? "color" : "f32";

  if ("value" in source ? !isNumber(source.value) : type !== wanted) fail(where + " takes " + wanted);
}

function exampleArgs(shorthand: ShorthandJson): readonly ExampleJson[] {
  if (shorthand.params.length === 0) return [];

  if (shorthand.params.length === 1) return [shorthand.example];

  if (!Array.isArray(shorthand.example)) fail(shorthand.name + ": the example needs an array of arguments");

  return shorthand.example;
}

function exampleArg(shorthand: ShorthandJson, param: ParamDef, value: Loose, file: ShorthandsFile): ExampleArg {
  const record = file.records[param.type];
  const where = shorthand.name + ": the example's " + param.name;

  if (record !== undefined) {
    if (!isObject(value) || record.fields.some((field) => !isNumber(value[camel(field.name)]))) fail(where + " needs " + record.fields.map((field) => camel(field.name)).join(", "));

    return value;
  }

  if (param.type === "f32") return isNumber(value) ? value : fail(where + " is not a number");

  return isString(value) ? value : fail(where + " is not a string");
}

function build(shorthand: ShorthandJson, props: PropsFile, file: ShorthandsFile): Shorthand {
  const types = new Set(["f32", "color", ...Object.keys(props.enums), ...Object.keys(file.records)]);

  if (!NAME_PATTERN.test(shorthand.name)) fail("name '" + shorthand.name + "' is not snake_case");

  if (props.props.some((prop) => prop.element !== true && camel(prop.name) === camel(shorthand.name))) fail(shorthand.name + " is the name of a style prop; a shorthand needs a name of its own");

  if (shorthand.sets.length === 0) fail(shorthand.name + " sets nothing");
  checkParams(shorthand, types);

  const sets = shorthand.sets.map(([propName, value]) => {
    const prop = props.props.find((candidate) => candidate.name === propName);

    if (prop === undefined) fail(shorthand.name + " sets " + propName + ", which is not a prop");
    const parsed = parseSource(shorthand, value, file);

    checkSet(shorthand, prop, parsed, props);

    return { prop, source: parsed.source };
  });

  const given = exampleArgs(shorthand);
  const args = shorthand.params.map((param, index) => exampleArg(shorthand, param, given[index], file));

  return { name: shorthand.name, doc: shorthand.doc, params: shorthand.params, sets, example: shorthand.example, args };
}

/** Reads and checks schema/shorthands.json against the props. */
export function loadShorthands(root: string, props: PropsFile): Shorthands {
  const file: ShorthandsFile = JSON.parse(readFileSync(join(root, "schema", "shorthands.json"), "utf8"));
  const names = file.shorthands.map((entry) => entry.name);

  for (const [name, record] of Object.entries(file.records)) {
    if (record.fields.some((field) => field.type !== "f32")) fail("record " + name + " has a field that is not f32");
  }

  const list = file.shorthands.map((shorthand) => build(shorthand, props, file));

  if (new Set(names.map(camel)).size !== names.length) fail("duplicate shorthand name");

  return { records: file.records, list };
}

/** "scale_xy" as the TS style key. */
export function keyOf(shorthand: { readonly name: string }): string {
  return camel(shorthand.name);
}
