import { accent, theme, type } from "@scx/tokens";

import { ENUMS, PROPS } from "../../../schema/generated/schema.ts";
import { SHORTHANDS } from "../../../schema/generated/shorthands.ts";

import type { PropInfo } from "../../../schema/generated/schema.ts";
import type { ShorthandInfo } from "../../../schema/generated/shorthands.ts";

/**
 * Every table the value generator reads, in one value, so a test can hand it a changed copy (a prop added to the schema) and see
 * the generator follow. SCHEMA_TABLES is the real one: schema/generated (props, enums, shorthands) and @scx/tokens (tokens).
 */

/** A color token (a "#rrggbbaa" string) or a text style token, with the dotted name it has in @scx/tokens. */
export type ColorToken = { readonly name: string; readonly value: string };

export type TypeToken = { readonly name: string; readonly value: { readonly size: number; readonly weight: number; readonly lineHeight: number } };

export type Tables = {
  readonly props: readonly PropInfo[];
  readonly enums: ReadonlyMap<string, readonly string[]>;
  readonly shorthands: readonly ShorthandInfo[];
  readonly colorTokens: readonly ColorToken[];
  readonly typeTokens: readonly TypeToken[];
};

function themeTokens(): readonly ColorToken[] {
  const tokens: ColorToken[] = [];

  for (const [appearance, colors] of Object.entries(theme)) {
    for (const [name, value] of Object.entries<string>(colors)) tokens.push({ name: `theme.${appearance}.${name}`, value });
  }

  for (const [appearance, value] of Object.entries<string>(accent)) tokens.push({ name: `accent.${appearance}`, value });

  return tokens;
}

export const SCHEMA_TABLES: Tables = {
  props: PROPS,
  enums: new Map(Object.entries(ENUMS)),
  shorthands: SHORTHANDS,
  colorTokens: themeTokens(),
  typeTokens: Object.entries(type).map(([name, value]) => ({ name: `type.${name}`, value })),
};

/** A copy of the tables with one more prop, as if schema/props.json had a new entry. */
export function withProp(tables: Tables, info: PropInfo): Tables {
  return { ...tables, props: [...tables.props, info] };
}

/**
 * Whether the style key (`element` false) or element prop may be written on this element type. A shorthand sets only props any
 * element takes; one of them, `direction`, has the name of an element prop.
 */
export function takes(tables: Tables, key: string, type: string, element: boolean): boolean {
  const on = tables.props.find((candidate) => candidate.name === key && (candidate.element === true) === element)?.on;

  return on === undefined || on.includes(type);
}

/** The same for an entry of a node's `props`: an element prop or a string prop of a style, by its own name. */
export function takesProp(tables: Tables, key: string, type: string): boolean {
  const on = tables.props.find((candidate) => candidate.name === key)?.on;

  return on === undefined || on.includes(type);
}

/** The tables without string props: the C++ builder has no function for them until their milestones, so apps that it also builds use these. */
export function withoutStrings(tables: Tables): Tables {
  return { ...tables, props: tables.props.filter((info) => info.kind !== "str") };
}

/** The prop with this name, from these tables. */
export function propNamed(tables: Tables, name: string): PropInfo {
  const info = tables.props.find((candidate) => candidate.name === name);

  if (info === undefined) throw new Error(`the tables have no prop "${name}"`);

  return info;
}
