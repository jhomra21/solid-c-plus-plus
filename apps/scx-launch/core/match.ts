/**
 * Which apps a typed text finds, best first (plans/launcher-l1-design.md, 6.1). The levels follow the idea of Switchblade's
 * match classes (anomalyco/switchblade, src/search/matcher.blood, MIT), without its scores.
 */
import { fold, foldPoint, isUpper } from "./fold.ts";
import { learnedChoice, openScores } from "./usage.ts";
import type { UsageState } from "./usage.ts";

export type App = { readonly id: string; readonly name: string; readonly alternates: readonly string[] };

/** 1 the whole name, 2 its start, 3 a word's start, 4 first letters, 5 anywhere, 6 letters in order; an alternate name is one more. */
export type Match = { readonly app: App; readonly level: number };

type Key = { readonly folded: string; readonly starts: readonly number[]; readonly initials: string };

type Entry = { readonly app: App; readonly name: Key; readonly alternates: readonly Key[] };

export type Index = readonly Entry[];

/** ASCII punctuation and spaces, and the Unicode blocks of punctuation and spaces that names use. The apostrophes are not here. */
const SEPARATORS: readonly (readonly [number, number])[] = [
  [0x0000, 0x0026],
  [0x0028, 0x002f],
  [0x003a, 0x0040],
  [0x005b, 0x0060],
  [0x007b, 0x00bf],
  [0x2000, 0x2018],
  [0x201a, 0x206f],
  [0x3000, 0x303f],
  [0xff01, 0xff0f],
];

const isSeparator = (point: number): boolean => SEPARATORS.some(([first, last]) => point >= first && point <= last);

const APOSTROPHE = /^['\u2019]$/u;

type Letter = { readonly folded: string; readonly upper: boolean; readonly separator: boolean };

/** The name's characters that count for words: marks and apostrophes are left in the text but do not split or start a word. */
function lettersOf(name: string): Letter[] {
  return Array.from(name, (character) => {
    const point = character.codePointAt(0) ?? 0;

    return { folded: foldPoint(point), upper: isUpper(point), separator: isSeparator(point) };
  });
}

function startsWord(letters: readonly Letter[], index: number): boolean {
  const letter = letters[index];

  if (letter === undefined || letter.separator) return false;
  const previous = letters.slice(0, index).findLast((each) => each.folded !== "" && !APOSTROPHE.test(each.folded));

  if (previous === undefined || previous.separator) return true;

  if (!letter.upper) return false;
  const next = letters[index + 1];

  return !previous.upper || (next !== undefined && !next.upper && !next.separator && next.folded !== "");
}

function keyOf(name: string): Key {
  const letters = lettersOf(name);
  const starts: number[] = [];
  let folded = "";
  let initials = "";

  for (const [index, letter] of letters.entries()) {
    if (letter.folded !== "" && startsWord(letters, index)) {
      starts.push(folded.length);
      initials += String.fromCodePoint(letter.folded.codePointAt(0) ?? 0);
    }

    folded += letter.folded;
  }

  return { folded, starts, initials };
}

export function prepare(apps: readonly App[]): Index {
  return apps.map((app) => ({ app, name: keyOf(app.name), alternates: app.alternates.map(keyOf) }));
}

function inOrder(text: string, query: string): boolean {
  let from = 0;

  for (const character of query) {
    const found = text.indexOf(character, from);

    if (found < 0) return false;
    from = found + character.length;
  }

  return true;
}

type Level = (key: Key, query: string) => boolean;

const LEVELS: readonly Level[] = [
  (key, query) => key.folded === query,
  (key, query) => key.folded.startsWith(query),
  (key, query) => key.starts.some((start) => key.folded.startsWith(query, start)),
  (key, query) => key.initials.includes(query),
  (key, query) => key.folded.includes(query),
  (key, query) => Array.from(query).length >= 3 && inOrder(key.folded, query),
];

function levelOf(key: Key, query: string): number {
  const found = LEVELS.findIndex((matches) => matches(key, query));

  return found < 0 ? Number.POSITIVE_INFINITY : found + 1;
}

function entryLevel(entry: Entry, query: string): number {
  return Math.min(levelOf(entry.name, query), ...entry.alternates.map((key) => levelOf(key, query) + 1));
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every app the text finds. An empty text finds all of them, by how much they are used and then by name. */
export function rank(index: Index, typed: string, usage: UsageState, now: number): Match[] {
  const query = fold(typed).trim();
  const scores = openScores(usage, now);
  const learned = learnedChoice(usage, typed);
  const found: { readonly entry: Entry; readonly level: number; readonly first: number; readonly score: number }[] = [];

  for (const entry of index) {
    const level = query === "" ? 1 : entryLevel(entry, query);

    if (level === Number.POSITIVE_INFINITY) continue;
    found.push({ entry, level, first: entry.app.id === learned ? 0 : 1, score: scores.get(entry.app.id) ?? 0 });
  }

  found.sort(
    (a, b) =>
      a.first - b.first ||
      a.level - b.level ||
      b.score - a.score ||
      compare(a.entry.name.folded, b.entry.name.folded) ||
      compare(a.entry.app.name, b.entry.app.name) ||
      compare(a.entry.app.id, b.entry.app.id),
  );

  return found.map(({ entry, level }) => ({ app: entry.app, level }));
}
