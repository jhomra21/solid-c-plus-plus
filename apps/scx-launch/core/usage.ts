/**
 * What the launcher learns from openings (plans/launcher-l1-design.md, 6.2), a simpler form of Switchblade's usage store
 * (anomalyco/switchblade, src/search/usage.blood, MIT). Pure: time is an argument, in milliseconds.
 */
import { fold } from "./fold.ts";

type Score = { readonly score: number; readonly at: number };

export type AppUse = Score & { readonly id: string };

export type PairUse = Score & { readonly text: string; readonly id: string };

/** What was opened last for a text, and the app that was opened twice in a row for it ("" for none). */
export type TextChoice = { readonly text: string; readonly last: string; readonly pinned: string };

export type UsageState = { readonly apps: readonly AppUse[]; readonly pairs: readonly PairUse[]; readonly texts: readonly TextChoice[] };

export const MAX_APPS = 1024;

export const MAX_PAIRS = 2048;

/** A longer text is not something anyone types twice, and it would let the stored state grow past its limit. */
const MAX_TEXT = 64;

const DAY = 86_400_000;

const APP_HALF_LIFE = 10 * DAY;

const PAIR_HALF_LIFE = 30 * DAY;

export function emptyUsage(): UsageState {
  return { apps: [], pairs: [], texts: [] };
}

/** A clock that moved back counts as no time passed, so a score never grows by waiting. */
const decayed = (entry: Score, halfLife: number, now: number): number => entry.score * 2 ** (-Math.max(0, now - entry.at) / halfLife);

const textKey = (typed: string): string => fold(typed).trim();

export function openScores(state: UsageState, now: number): Map<string, number> {
  return new Map(state.apps.map((use) => [use.id, decayed(use, APP_HALF_LIFE, now)]));
}

export function learnedChoice(state: UsageState, typed: string): string | undefined {
  const text = textKey(typed);
  const pinned = state.texts.find((choice) => choice.text === text)?.pinned;

  return pinned === "" ? undefined : pinned;
}

/** Keeps `kept` and the strongest of the others, so a full table still takes something new. */
function cap<T extends Score>(entries: readonly T[], kept: T, limit: number, halfLife: number, now: number): T[] {
  if (entries.length < limit) return [...entries, kept];
  const strongest = entries.toSorted((a, b) => decayed(b, halfLife, now) - decayed(a, halfLife, now)).slice(0, limit - 1);

  return [...strongest, kept];
}

function recordPair(state: UsageState, text: string, id: string, now: number): Pick<UsageState, "pairs" | "texts"> {
  const old = state.pairs.find((pair) => pair.text === text && pair.id === id);
  const score = old === undefined ? 1 : decayed(old, PAIR_HALF_LIFE, now) + 1;
  const others = state.pairs.filter((pair) => pair !== old);
  const pairs = cap(others, { text, id, score, at: Math.max(now, old?.at ?? now) }, MAX_PAIRS, PAIR_HALF_LIFE, now);

  const before = state.texts.find((choice) => choice.text === text);
  const pinned = before?.last === id ? id : (before?.pinned ?? "");
  const live = new Set(pairs.map((pair) => pair.text));
  const texts = [...state.texts.filter((choice) => choice.text !== text && live.has(choice.text)), { text, last: id, pinned }];

  return { pairs, texts };
}

/** The state after `id` was opened with `typed` in the field. */
export function recordOpen(state: UsageState, typed: string, id: string, now: number): UsageState {
  const old = state.apps.find((use) => use.id === id);
  const score = old === undefined ? 1 : decayed(old, APP_HALF_LIFE, now) + 1;
  const others = state.apps.filter((use) => use !== old);
  const apps = cap(others, { id, score, at: Math.max(now, old?.at ?? now) }, MAX_APPS, APP_HALF_LIFE, now);
  const text = textKey(typed);

  if (text === "" || Array.from(text).length > MAX_TEXT) return { ...state, apps };

  return { apps, ...recordPair(state, text, id, now) };
}

const HEADER = "scx-launch-usage 1";

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\\", "\\\\"],
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\r", "\\r"],
]);

const UNESCAPES: ReadonlyMap<string, string> = new Map([...ESCAPES].map(([plain, escaped]) => [escaped, plain]));

const escape = (text: string): string => text.replaceAll(/[\\\t\n\r]/gu, (character) => ESCAPES.get(character) ?? character);

/** Null for a backslash that starts no escape. */
function unescape(field: string): string | null {
  let bad = false;

  const text = field.replaceAll(/\\.?/gu, (pair) => {
    const plain = UNESCAPES.get(pair);

    if (plain === undefined) bad = true;

    return plain ?? "";
  });

  return bad ? null : text;
}

/** One line a record, tab separated. The state is text so that loading it needs no check of what JSON happened to hold. */
export function serializeUsage(state: UsageState): string {
  const apps = state.apps.map((use) => ["a", escape(use.id), String(use.score), String(use.at)]);
  const pairs = state.pairs.map((pair) => ["p", escape(pair.text), escape(pair.id), String(pair.score), String(pair.at)]);
  const texts = state.texts.map((choice) => ["t", escape(choice.text), escape(choice.last), escape(choice.pinned)]);

  return [HEADER, ...[...apps, ...pairs, ...texts].map((fields) => fields.join("\t"))].join("\n") + "\n";
}

const NUMBER = /^-?(\d+(\.\d+)?(e[+-]?\d+)?)$/u;

function numberOf(field: string | undefined, low: number, high: number): number | null {
  const value = field !== undefined && NUMBER.test(field) ? Number(field) : Number.NaN;

  return value >= low && value <= high ? value : null;
}

function scoreOf(score: string | undefined, at: string | undefined): Score | null {
  const points = numberOf(score, 0, 1e9);
  const time = numberOf(at, -8.64e15, 8.64e15);

  return points === null || time === null ? null : { score: points, at: time };
}

type Draft = { readonly apps: Map<string, AppUse>; readonly pairs: Map<string, PairUse>; readonly texts: Map<string, TextChoice> };

type Reader = (fields: readonly string[], draft: Draft) => boolean;

function add<T>(map: Map<string, T>, key: string, value: T, limit: number): boolean {
  if (map.has(key) || map.size >= limit) return false;
  map.set(key, value);

  return true;
}

const READERS: ReadonlyMap<string, { readonly fields: number; readonly read: Reader }> = new Map([
  [
    "a",
    {
      fields: 3,
      read: ([id = "", score, at], draft) => {
        const parsed = scoreOf(score, at);

        return parsed !== null && add(draft.apps, id, { id, ...parsed }, MAX_APPS);
      },
    },
  ],
  [
    "p",
    {
      fields: 4,
      read: ([text = "", id = "", score, at], draft) => {
        const parsed = scoreOf(score, at);

        return parsed !== null && add(draft.pairs, JSON.stringify([text, id]), { text, id, ...parsed }, MAX_PAIRS);
      },
    },
  ],
  ["t", { fields: 3, read: ([text = "", last = "", pinned = ""], draft) => add(draft.texts, text, { text, last, pinned }, MAX_PAIRS) }],
]);

function readLine(line: string, draft: Draft): boolean {
  const [kind = "", ...raw] = line.split("\t");
  const reader = READERS.get(kind);
  const fields = raw.map(unescape).filter((field) => field !== null);

  return reader !== undefined && raw.length === reader.fields && fields.length === raw.length && reader.read(fields, draft);
}

export type ParsedUsage = { readonly ok: true; readonly state: UsageState } | { readonly ok: false; readonly error: string };

export function parseUsage(stored: string): ParsedUsage {
  const lines = stored.split("\n");

  if (lines[0] !== HEADER) return { ok: false, error: "not a usage file of version 1" };

  // The writer ends every line, so a file that does not end with one was cut.
  if (lines.at(-1) !== "") return { ok: false, error: "the file is cut short" };
  const draft: Draft = { apps: new Map(), pairs: new Map(), texts: new Map() };

  for (const [index, line] of lines.slice(1, -1).entries()) {
    if (!readLine(line, draft)) return { ok: false, error: `bad record on line ${index + 2}` };
  }

  return { ok: true, state: { apps: [...draft.apps.values()], pairs: [...draft.pairs.values()], texts: [...draft.texts.values()] } };
}
