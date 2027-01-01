/** Reads the Unicode files about UAX #9, and the table made from them that is checked in for the runs that have no downloads. */
import { BIDI_CLASSES } from "./bidi-reference.ts";

import type { BidiClass, Bracket, Character, Direction } from "./bidi-reference.ts";

export const BIDI_TABLE = "tools/unicode/bidi-table.json";

/** Ranges of Bidi_Class in order, as first, last and class; brackets as code point, its pair, and "o" or "c". */
export type BidiTable = {
  readonly version: string;
  readonly classes: readonly (readonly [number, number, string])[];
  readonly brackets: readonly (readonly [number, number, string])[];
  /** Lines of BidiCharacterTest.txt. */
  readonly cases: readonly string[];
};

const LONG_NAMES = new Map<string, BidiClass>([["Left_To_Right", "L"], ["Right_To_Left", "R"], ["Arabic_Letter", "AL"], ["European_Terminator", "ET"]]);

export function isBidiClass(name: string): name is BidiClass {
  return BIDI_CLASSES.some((known) => known === name);
}

function classNamed(name: string): BidiClass {
  const found = LONG_NAMES.get(name) ?? name;

  if (!isBidiClass(found)) throw new Error(`"${name}" is not a Bidi_Class`);

  return found;
}

const hex = (digits: string | undefined): number => Number.parseInt(digits ?? "", 16);

/** Every range of DerivedBidiClass.txt. The ones of `@missing` come first, for what has no line of its own. */
export function readBidiClasses(text: string): (readonly [number, number, BidiClass])[] {
  const found: (readonly [number, number, BidiClass])[] = [];

  for (const pattern of [/^# @missing: ([0-9A-F]+)(?:\.\.([0-9A-F]+))?; (\w+)/gmu, /^([0-9A-F]+)(?:\.\.([0-9A-F]+))?\s*; (\w+)/gmu]) {
    for (const [, first, last, name] of text.matchAll(pattern)) found.push([hex(first), hex(last ?? first), classNamed(name ?? "")]);
  }

  return found;
}

export function readBrackets(text: string): (readonly [number, number, string])[] {
  return [...text.matchAll(/^([0-9A-F]+); ([0-9A-F]+); ([oc])/gmu)].map(([, point, other, kind]) => [hex(point), hex(other), kind ?? ""]);
}

/** The character a code point is to UAX #9. */
export function characterReader(table: Pick<BidiTable, "classes" | "brackets">): (point: number) => Character {
  const brackets = new Map<number, Bracket>(table.brackets.map(([point, other, kind]) => [point, { other, opens: kind === "o" }]));

  const known = new Map<number, Character>();

  return (point) => {
    const before = known.get(point);

    if (before !== undefined) return before;
    const range = table.classes.findLast(([first, last]) => point >= first && point <= last);
    const made: Character = { point, type: classNamed(range?.[2] ?? "L"), bracket: brackets.get(point) };

    known.set(point, made);

    return made;
  };
}

export type CharacterCase = {
  readonly points: readonly number[];
  readonly direction: Direction;
  readonly base: number;
  readonly levels: readonly (number | undefined)[];
  readonly order: readonly number[];
};

const DIRECTIONS: readonly Direction[] = ["ltr", "rtl", "auto"];

const numbers = (list: string | undefined): number[] => (list ?? "").split(" ").filter((item) => item !== "").map(Number);

export const levelsIn = (list: string | undefined): (number | undefined)[] =>
  (list ?? "").trim().split(/\s+/u).filter((item) => item !== "").map((item) => (item === "x" ? undefined : Number(item)));

/** A line of BidiCharacterTest.txt, or undefined for a comment. */
export function readCharacterCase(line: string): CharacterCase | undefined {
  if (!/^[0-9A-F]/u.test(line)) return undefined;
  const [points, direction, base, levels, order] = line.trim().split(";");

  return {
    points: (points ?? "").split(" ").map(hex),
    direction: DIRECTIONS[Number(direction)] ?? "auto",
    base: Number(base),
    levels: levelsIn(levels),
    order: numbers(order),
  };
}
