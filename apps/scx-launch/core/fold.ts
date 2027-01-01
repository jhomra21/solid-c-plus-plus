/**
 * Lower case without accents, for matching. Only a generated table and arithmetic: in our V8 the string functions that do
 * this return ASCII answers or their input (plans/launcher-l1-design.md, E6).
 */
import { FOLDS, UPPER } from "./fold-data.ts";

const parsePoints = (text: string): string => (text === "" ? "" : String.fromCodePoint(...text.split(".").map((part) => Number.parseInt(part, 16))));

function readTable(): ReadonlyMap<number, string> {
  const table = new Map<number, string>();

  for (const line of FOLDS) {
    for (const entry of line.split(" ")) {
      const colon = entry.indexOf(":");

      table.set(Number.parseInt(entry.slice(0, colon), 16), parsePoints(entry.slice(colon + 1)));
    }
  }

  return table;
}

const TABLE = readTable();

const UPPER_RANGES: readonly (readonly [number, number])[] = UPPER.flatMap((line) => line.split(" ")).map((range) => {
  const [low = "", high = ""] = range.split("-");

  return [Number.parseInt(low, 16), Number.parseInt(high, 16)] as const;
});

export function isUpper(point: number): boolean {
  let low = 0;
  let high = UPPER_RANGES.length - 1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    const [first, last] = UPPER_RANGES[middle] ?? [0, 0];

    if (point < first) high = middle - 1;
    else if (point > last) low = middle + 1;
    else return true;
  }

  return false;
}

/** A Hangul syllable as its jamo (The Unicode Standard, section 3.12). */
function hangul(point: number): string {
  const index = point - 0xac00;
  const tail = index % 28;
  const lead = 0x1100 + Math.floor(index / 588);
  const vowel = 0x1161 + Math.floor((index % 588) / 28);

  return tail === 0 ? String.fromCodePoint(lead, vowel) : String.fromCodePoint(lead, vowel, 0x11a7 + tail);
}

export function foldPoint(point: number): string {
  if (point >= 0xac00 && point <= 0xd7a3) return hangul(point);

  return TABLE.get(point) ?? String.fromCodePoint(point);
}

export function fold(text: string): string {
  let folded = "";

  for (const character of text) folded += foldPoint(character.codePointAt(0) ?? 0);

  return folded;
}
