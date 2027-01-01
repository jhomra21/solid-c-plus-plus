/**
 * Writes apps/scx-launch/core/fold-data.ts from the pinned Unicode Character Database. Our V8 is built without Intl, so it
 * cannot normalize or change the case of anything but ASCII.
 *
 * A code point's folded form is: its full case folding (CaseFolding.txt, status C and F), canonically decomposed, without the
 * combining diacritical marks. A Latin letter with a stroke, hook or bar has no decomposition, so it is folded to the letter
 * its name starts with ("LATIN SMALL LETTER O WITH STROKE" is "o").
 *
 * Left out: the CJK compatibility ideographs, compatibility decompositions (ligatures, full-width forms, superscripts), and
 * the reordering of marks that are kept. Hangul syllables are decomposed by fold.ts, by arithmetic.
 */
import { emit, pinned, pinOf } from "../zones/pinned.ts";

type Row = { readonly name: string; readonly category: string; readonly decomposition: readonly number[] };

/** Combining diacritical marks: the accents. Marks of other scripts (kana voicing, Indic vowel signs) are letters' parts. */
const ACCENTS: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x0483, 0x0489],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];

const LEFT_OUT: readonly (readonly [number, number])[] = [
  [0xf900, 0xfaff],
  [0x2f800, 0x2fa1f],
];

const within = (ranges: readonly (readonly [number, number])[], point: number): boolean => ranges.some(([low, high]) => point >= low && point <= high);

const hex = (point: number): string => point.toString(16);

function rowsOf(text: string): Map<number, Row> {
  const rows = new Map<number, Row>();

  for (const line of text.split("\n")) {
    const fields = line.split(";");
    const [code = "", name = "", category = ""] = fields;
    const mapping = fields[5] ?? "";

    if (code === "") continue;
    const decomposition = mapping === "" || mapping.startsWith("<") ? [] : mapping.split(" ").map((part) => Number.parseInt(part, 16));

    rows.set(Number.parseInt(code, 16), { name, category, decomposition });
  }

  return rows;
}

function caseFoldingsOf(text: string): Map<number, readonly number[]> {
  const foldings = new Map<number, readonly number[]>();

  for (const line of text.split("\n")) {
    const [code = "", status = "", mapping = ""] = line.split("#")[0]?.split(";").map((part) => part.trim()) ?? [];

    if (status === "C" || status === "F") foldings.set(Number.parseInt(code, 16), mapping.split(" ").map((part) => Number.parseInt(part, 16)));
  }

  return foldings;
}

function plainLetters(rows: ReadonlyMap<number, Row>): Map<number, number> {
  const byName = new Map([...rows].map(([point, row]) => [row.name, point]));
  const plain = new Map<number, number>();

  for (const [point, row] of rows) {
    const base = /^(LATIN (?:SMALL|CAPITAL) LETTER [A-Z]) WITH /u.exec(row.name)?.[1];
    const target = base === undefined || row.decomposition.length > 0 ? undefined : byName.get(base);

    if (target !== undefined) plain.set(point, target);
  }

  return plain;
}

type Data = { readonly rows: ReadonlyMap<number, Row>; readonly foldings: ReadonlyMap<number, readonly number[]>; readonly plain: ReadonlyMap<number, number> };

function fold(data: Data, point: number): readonly number[] {
  const next = data.foldings.get(point) ?? nonEmpty(data.rows.get(point)?.decomposition);

  if (next !== undefined) return next.flatMap((part) => fold(data, part));

  const plain = data.plain.get(point);

  if (plain !== undefined) return fold(data, plain);

  return within(ACCENTS, point) && data.rows.get(point)?.category === "Mn" ? [] : [point];
}

const nonEmpty = (points: readonly number[] | undefined): readonly number[] | undefined => (points === undefined || points.length === 0 ? undefined : points);

function entriesOf(data: Data): string[] {
  const entries: string[] = [];

  for (const point of [...data.rows.keys()].sort((a, b) => a - b)) {
    if (within(LEFT_OUT, point)) continue;
    const folded = fold(data, point);

    if (folded.length !== 1 || folded[0] !== point) entries.push(`${hex(point)}:${folded.map(hex).join(".")}`);
  }

  return entries;
}

function upperRanges(rows: ReadonlyMap<number, Row>): string[] {
  const ranges: [number, number][] = [];

  for (const point of [...rows.keys()].sort((a, b) => a - b)) {
    const category = rows.get(point)?.category;

    if (category !== "Lu" && category !== "Lt") continue;
    const last = ranges.at(-1);

    if (last !== undefined && last[1] === point - 1) last[1] = point;
    else ranges.push([point, point]);
  }

  return ranges.map(([low, high]) => `${hex(low)}-${hex(high)}`);
}

function lines(entries: readonly string[], perLine: number): string {
  const out: string[] = [];

  for (let start = 0; start < entries.length; start += perLine) out.push(`  "${entries.slice(start, start + perLine).join(" ")}",`);

  return out.join("\n");
}

async function main(): Promise<number> {
  const rows = rowsOf((await pinned("unicode_data")).toString("utf8"));
  const foldings = caseFoldingsOf((await pinned("unicode_case_folding")).toString("utf8"));
  const data = { rows, foldings, plain: plainLetters(rows) };
  const entries = entriesOf(data);
  const version = pinOf("unicode_data").version;

  const content = `// Generated by tools/unicode/gen-fold.ts from Unicode ${version} (UnicodeData.txt, CaseFolding.txt). Do not edit.
// ${entries.length} entries "point:folded.points" in hex; an empty right side is a mark that is dropped.

export const FOLDS: readonly string[] = [
${lines(entries, 10)}
];

/** The ranges of upper case and title case letters, "first-last" in hex. */
export const UPPER: readonly string[] = [
${lines(upperRanges(rows), 10)}
];
`;

  return emit("apps/scx-launch/core/fold-data.ts", content, "launch:generate");
}

process.exitCode = await main();
