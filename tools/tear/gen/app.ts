import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import { ELEMENT_OF, PRIMITIVES, isLeaf } from "./spec.ts";
import type { AppSpec, NodeSpec, Primitive, StyleEntry } from "./spec.ts";
import { SCHEMA_TABLES, takes, takesProp } from "./tables.ts";
import type { Tables } from "./tables.ts";
import type { Json } from "./values.ts";
import { elementEntryGen, styleEntryGen } from "./writes.ts";

/**
 * The app generator (T1): a spec of 1 to 30 nodes, depth to about 6, built from the tables (schema/generated and tokens) through the
 * T0 value generator. A candidate is a list of raw nodes, each saying how far back its parent is; the mapping to parents is part of
 * the generator, so a shrunk list (a node dropped, an entry dropped) is always a valid spec ([valid-by-construction]).
 */

export const KEY_NAMES: readonly string[] = ["a", "b", "c", "d", "e", "f"];

export const MAX_NODES = 30;
export const MAX_BACK = 5;

const LONG_UNIT = "Wide word ";

/** Text by class: the classes an engine's text path is likely to get wrong. */
const TEXT_SAMPLES = {
  empty: [""],
  oneChar: ["a", "W", "7", "é", "日", "؏"],
  spaces: [" ", "   ", " \u00a0 ", "\t "],
  nonLatin: ["日本語のテキスト", "مرحبا بالعالم", "Привет мир", "हिन्दी पाठ", "한국어"],
  combining: ["e\u0301", "a\u0300\u0301\u0302", "n\u0303o", "\u0301"],
  emoji: ["🙂", "👨\u200d👩\u200d👧\u200d👦", "🇯🇵", "👍🏽", "❤\ufe0f", "😀 x 😀"],
  loneSurrogate: ["\ud800", "a\udc00b", "x\ud83d", "\udbff\udbff"],
  nul: ["a\u0000b", "\u0000", "text\u0000"],
  latin: ["Hello", "Lights on", "ab cd ef", "Mixed Case 123"],
} as const;

function longText(): Gen<string> {
  return gen.int({ min: 22, max: 40 }).map((count) => LONG_UNIT.repeat(count));
}

export function textGen(): Gen<string> {
  const from = (values: readonly string[]): Gen<string> => gen.constantFrom(...values);

  return gen.frequency<string>([
    [2, from(TEXT_SAMPLES.empty)],
    [2, from(TEXT_SAMPLES.oneChar)],
    [1, longText()],
    [2, from(TEXT_SAMPLES.spaces)],
    [2, from(TEXT_SAMPLES.nonLatin)],
    [2, from(TEXT_SAMPLES.combining)],
    [2, from(TEXT_SAMPLES.emoji)],
    [1, from(TEXT_SAMPLES.loneSurrogate)],
    [1, from(TEXT_SAMPLES.nul)],
    [4, from(TEXT_SAMPLES.latin)],
  ]);
}

type Raw = {
  readonly back: number;
  readonly kind: Primitive;
  readonly key: string | undefined;
  readonly style: readonly StyleEntry[];
  readonly props: readonly StyleEntry[];
  readonly text: string;
};

const REASONABLE = 1000;

/**
 * Keeps a number an app could mean: the T0 values reach the engine's whole range (1e30), which layout turns to infinity on purpose
 * and which tells a rule about layout nothing. A value past 1000 is brought to it, and stays inside every bound the schema has.
 */
function tame(value: Json): Json {
  if (Array.isArray(value)) return value.map(tame);

  // A number is its own conversion; an object, an array or a string is not.
  if (value === Number(value)) return Math.abs(value) > REASONABLE ? Math.sign(value) * REASONABLE : value;

  if (value !== null && value !== undefined && Object(value) === value) return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, tame(member)]));

  return value;
}

/** One valid style entry with its numbers brought to what an app could mean. */
export function tamedEntryGen(tables: Tables): Gen<StyleEntry> {
  return styleEntryGen(tables).map((entry) => ({ key: entry.key, value: tame(entry.value) }));
}

function styleGen(tables: Tables): Gen<readonly StyleEntry[]> {
  const small = (entries: Gen<StyleEntry>): Gen<StyleEntry> => entries.map((entry) => ({ key: entry.key, value: tame(entry.value) }));
  const any = small(styleEntryGen(tables));
  const clip = styleEntryGen(tables, ["clip"]).map((entry) => ({ ...entry, value: 1 }));
  const transform = small(styleEntryGen(tables, ["translate", "scaleXy", "translateX", "scale"]));
  const absolute = small(styleEntryGen(tables, ["absolute"]));

  const entry = gen.frequency<StyleEntry>([
    [8, any],
    [2, clip],
    [2, transform],
    [2, absolute],
  ]);

  return gen.frequency<readonly StyleEntry[]>([
    [3, gen.constant([])],
    [4, gen.array(entry, { minLength: 1, maxLength: 2 })],
    [2, gen.array(entry, { minLength: 3, maxLength: 5 })],
  ]);
}

function rawGen(tables: Tables): Gen<Raw> {
  return gen.record({
    back: gen.int({ min: 0, max: MAX_BACK }),
    kind: gen.frequency<Primitive>([
      [3, gen.constant("View")],
      [3, gen.constant("Text")],
      [2, gen.constant("Pressable")],
      [1, gen.constant("TextInput")],
    ]),
    key: gen.frequency<string | undefined>([
      [1, gen.constant(undefined)],
      [2, gen.constantFrom(...KEY_NAMES)],
    ]),
    style: styleGen(tables),
    // Drawn for any kind and cut to what the node's element type takes, so a shrunk list stays a valid app.
    props: gen.array(elementEntryGen(tables).map((entry) => ({ key: entry.key, value: tame(entry.value) })), { minLength: 0, maxLength: 4 }),
    text: textGen(),
  });
}

/** The parent of node `index`: `back` steps behind it, and above any Text or TextInput on the way (neither has children). */
function parentOf(nodes: readonly NodeSpec[], index: number, back: number): number {
  if (index === 0) return -1;
  let parent = Math.max(0, index - 1 - back);

  while (parent > 0 && isLeaf(nodes[parent]?.kind ?? "View")) parent = nodes[parent]?.parent ?? 0;

  return parent;
}

/** The entries the element type takes, one per key: the last one written wins. */
export function entriesFor(tables: Tables, kind: Primitive, entries: readonly StyleEntry[]): readonly StyleEntry[] {
  const kept = new Map(entries.flatMap((entry): [string, StyleEntry][] => (takesProp(tables, entry.key, ELEMENT_OF[kind]) ? [[entry.key, entry]] : [])));

  return [...kept.values()];
}

/** The nodes of a raw list. A root that cannot hold children is made a View. */
export function specOf(raws: readonly Raw[], tables: Tables = SCHEMA_TABLES): AppSpec {
  const nodes: NodeSpec[] = [];

  for (const [index, raw] of raws.entries()) {
    const kind: Primitive = index === 0 && isLeaf(raw.kind) ? "View" : raw.kind;
    const plain: NodeSpec = { parent: parentOf(nodes, index, raw.back), kind, style: raw.style.filter((entry) => takes(tables, entry.key, ELEMENT_OF[kind], false)) };
    const props = entriesFor(tables, kind, raw.props);
    const shown: NodeSpec = props.length === 0 ? plain : { ...plain, props };
    const keyed: NodeSpec = raw.key === undefined ? shown : { ...shown, key: raw.key };

    nodes.push(kind === "Text" ? { ...keyed, text: raw.text } : keyed);
  }

  return { nodes };
}

/** A whole app. */
export function appGen(tables: Tables): Gen<AppSpec> {
  return gen.array(rawGen(tables), { minLength: 1, maxLength: MAX_NODES }).map((raws) => specOf(raws, tables));
}

export { PRIMITIVES };
