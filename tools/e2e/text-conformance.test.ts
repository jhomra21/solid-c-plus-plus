/**
 * The engine's text segmentation and order against the conformance files of the Unicode versions its libraries have. The ways this can
 * fail are rows 25 to 28 of tools/e2e/text-caret.test.ts. The files are pinned in deps.lock.json and downloaded on the first run.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { characterReader, levelsIn, readBidiClasses, readBrackets, readCharacterCase } from "../unicode/bidi-data.ts";
import { orderLine, resolveLevels } from "../unicode/bidi-reference.ts";
import { pinned } from "../zones/pinned.ts";

import { bytesOf, rawLab } from "./text-lab.ts";

import type { BidiClass, Character, Direction } from "../unicode/bidi-reference.ts";
import type { Operation } from "./text-lab.ts";

const TIMEOUT_MS = 240_000;
const ARTIFACTS = join("artifacts", "e2e", "text-conformance");
const CHUNK = 50_000;

const CLUSTER_START = 1;
const BREAK_BEFORE = 2;

type Inside = { readonly base: number; readonly levels: readonly number[]; readonly runs: readonly (readonly [number, number, number])[]; readonly flags: readonly number[] };

const textOf = async (name: string): Promise<string> => (await pinned(name)).toString("utf8");

/** What the engine resolved for each paragraph, in order. */
async function insideOf(paragraphs: readonly { readonly text: string; readonly direction: Direction }[]): Promise<Inside[]> {
  const made: Inside[] = [];

  for (let from = 0; from < paragraphs.length; from += CHUNK) {
    const lines = await rawLab(paragraphs.slice(from, from + CHUNK).map((each): Operation => ({ op: "inside", ...each })));

    // SAFETY: the tool prints one object of this shape for each \`inside\` (engine/text-lab-cli/inside.cc).
    made.push(...lines.map((line) => JSON.parse(line) as Inside));
  }

  return made;
}

/** One case of either file: a paragraph, and the levels and order the file gives. */
type BidiCase = {
  readonly name: string;
  readonly text: readonly Character[];
  readonly direction: Direction;
  readonly base: number | undefined;
  readonly levels: readonly (number | undefined)[];
  readonly order: readonly number[];
};

/** A character of each class, for the cases that name classes only. */
const SAMPLES: Readonly<Record<BidiClass, number>> = {
  L: 0x61, R: 0x5D0, AL: 0x627, EN: 0x31, ES: 0x2B, ET: 0x24, AN: 0x661, CS: 0x2C, NSM: 0x300, BN: 0xAD, B: 0x2029, S: 0x9, WS: 0x20, ON: 0x21,
  LRE: 0x202A, LRO: 0x202D, RLE: 0x202B, RLO: 0x202E, PDF: 0x202C, LRI: 0x2066, RLI: 0x2067, FSI: 0x2068, PDI: 0x2069,
};

const DIRECTION_BITS: readonly (readonly [number, Direction])[] = [[1, "auto"], [2, "ltr"], [4, "rtl"]];

/** Every case of BidiTest.txt: each line with each of the directions it is for. */
function classCases(file: string, read: (point: number) => Character): BidiCase[] {
  const made: BidiCase[] = [];
  let levels: readonly (number | undefined)[] = [];
  let order: readonly number[] = [];

  for (const line of file.split("\n")) {
    if (line.startsWith("@Levels:")) levels = levelsIn(line.slice("@Levels:".length));

    if (line.startsWith("@Reorder:")) order = levelsIn(line.slice("@Reorder:".length)).filter((index) => index !== undefined);

    if (!/^[A-Z]/u.test(line)) continue;
    const [types, bits] = line.split(";");
    // SAFETY: the line is a list of Bidi_Class names, and a wrong one fails in \`read\` with its undefined sample.
    const text = (types ?? "").trim().split(" ").map((type) => read(SAMPLES[type as BidiClass]));

    for (const [bit, direction] of DIRECTION_BITS) {
      if (Math.floor(Number(bits) / bit) % 2 === 1) made.push({ name: `${line} ${direction}`, text, direction, base: undefined, levels, order });
    }
  }

  return made;
}

async function bidiCases(): Promise<{ readonly characters: readonly BidiCase[]; readonly classes: readonly BidiCase[] }> {
  const read = characterReader({ classes: readBidiClasses(await textOf("unicode_bidi_class")), brackets: readBrackets(await textOf("unicode_bidi_brackets")) });

  const characters = (await textOf("unicode_bidi_character_test")).split("\n").flatMap((line): BidiCase[] => {
    const found = readCharacterCase(line);

    return found === undefined ? [] : [{ name: line, ...found, text: found.points.map(read) }];
  });

  return { characters, classes: classCases(await textOf("unicode_bidi_test"), read) };
}

/** The first few of a list of differences, and how many there are. */
const summary = (found: readonly string[]): readonly [number, readonly string[]] => [found.length, found.slice(0, 5)];

const NONE = [0, []] as const;

/** The indices of the characters from left to right, by the engine's runs. */
function orderIn(made: Inside, starts: readonly number[]): number[] {
  return made.runs.flatMap(([from, to, rtl]) => {
    const inRun = [...starts.keys()].filter((index) => (starts[index] ?? 0) >= from && (starts[index] ?? 0) < to);

    return rtl === 1 ? inRun.toReversed() : inRun;
  });
}

/** How the engine differs from a case, or undefined. The character that ends the paragraph is not in its text. */
function engineDifference(each: BidiCase, made: Inside): string | undefined {
  const text = each.text.at(-1)?.type === "B" ? each.text.slice(0, -1) : each.text;

  if (text.length === 0) return undefined;
  const expected = resolveLevels(each.text, each.direction);
  let at = 0;

  const starts = text.map(({ point }) => {
    const start = at;

    at += bytesOf(String.fromCodePoint(point));

    return start;
  });

  const kept = [...text.keys()].filter((index) => expected.levels[index] !== undefined);
  const order = orderIn(made, starts).filter((index) => kept.includes(index));
  const wantedOrder = each.order.filter((index) => index < text.length);
  const same = made.base === expected.base && kept.every((index) => made.levels[index] === expected.levels[index]) && order.join() === wantedOrder.join();

  return same ? undefined : `${each.name}: base ${made.base}, levels ${made.levels.join(" ")}, order ${order.join(" ")}`;
}

const stringOf = (text: readonly Character[]): string => String.fromCodePoint(...(text.at(-1)?.type === "B" ? text.slice(0, -1) : text).map(({ point }) => point));

describe("UAX #9", () => {
  test("[bidi-reference-proven] the reference gives the levels and order of every case of both conformance files", async () => {
    const { characters, classes } = await bidiCases();

    expect([characters.length, classes.length]).toEqual([91_707, 770_241]);

    const wrong = [...characters, ...classes].filter((each) => {
      const resolved = resolveLevels(each.text, each.direction);
      const line = orderLine(each.text, resolved, 0, each.text.length);

      return (each.base !== undefined && each.base !== resolved.base) || line.levels.join() !== each.levels.join() || line.order.join() !== each.order.join();
    });

    expect(summary(wrong.map(({ name }) => name))).toEqual(NONE);
  }, TIMEOUT_MS);

  test("[bidi-conformance] the engine gives the levels and order of every case", async () => {
    const { characters, classes } = await bidiCases();

    for (const cases of [characters, classes]) {
      const wrong: string[] = [];

      for (let from = 0; from < cases.length; from += CHUNK) {
        const part = cases.slice(from, from + CHUNK);
        const made = await insideOf(part.map(({ text, direction }) => ({ text: stringOf(text), direction })));

        for (const [index, each] of part.entries()) {
          const inside = made[index];
          const difference = inside === undefined ? "no result" : engineDifference(each, inside);

          if (difference !== undefined) wrong.push(difference);
        }
      }

      expect(summary(wrong)).toEqual(NONE);
    }
  }, TIMEOUT_MS);
});

/** A line of a break test: the text and the byte offsets its breaks are at, without the start and the end. */
type BreakCase = { readonly name: string; readonly text: string; readonly breaks: readonly number[] };

function breakCases(file: string): BreakCase[] {
  return file.split("\n").flatMap((line) => {
    if (!/^[÷×]/u.test(line)) return [];
    const name = (line.split("#")[0] ?? "").trim();
    const breaks: number[] = [];
    let text = "";

    for (const [, mark, point] of name.matchAll(/([÷×]) ([0-9A-F]+)/gu)) {
      if (mark === "÷" && text !== "") breaks.push(bytesOf(text));
      text += String.fromCodePoint(Number.parseInt(point ?? "", 16));
    }

    return [{ name, text, breaks }];
  });
}

/** `broken` when a hard break ends it. */
type Paragraph = { readonly text: string; readonly start: number; readonly broken: boolean };

/** The paragraphs of a text, as the engine cuts it before it looks for other breaks. */
function paragraphsOf(text: string): Paragraph[] {
  const made: Paragraph[] = [];
  let start = 0;

  for (const [whole, paragraph] of text.matchAll(/([^\n\v\f\r\u0085\u2028\u2029]*)(?:\r\n|[\n\v\f\r\u0085\u2028\u2029]|$)/gu)) {
    made.push({ text: paragraph ?? "", start, broken: whole !== paragraph });
    start += bytesOf(whole);
  }

  // The end of the text matches once more after text that has no hard break at its end.
  return made.filter((each, index) => index === 0 || each.start < bytesOf(text));
}

/** The breaks the engine finds in each case: after hard breaks, before them for clusters, and where the flag is set. */
async function engineBreaks(cases: readonly BreakCase[], flag: number): Promise<number[][]> {
  const parts = cases.map(({ text }) => paragraphsOf(text));
  const made = await insideOf(parts.flat().map(({ text }) => ({ text, direction: "ltr" })));
  let next = 0;

  return parts.map((paragraphs) =>
    paragraphs.flatMap(({ text, start, broken }) => {
      const flags = made[next]?.flags ?? [];

      const end = broken && flag === CLUSTER_START && text !== "" ? [start + bytesOf(text)] : [];
      const inside = [...flags.keys()].flatMap((at) => (at > 0 && Math.floor((flags[at] ?? 0) / flag) % 2 === 1 ? [start + at] : []));

      next += 1;

      return [...(start === 0 ? [] : [start]), ...inside, ...end];
    }));
}

/** The cases that differ, as text, and the same in a file for reading. */
function differing(name: string, cases: readonly BreakCase[], found: readonly (readonly number[])[]): string[] {
  const lines = cases.flatMap((each, index) => (each.breaks.join() === found[index]?.join() ? [] : [`${each.name} | file ${each.breaks.join(" ")} | engine ${found[index]?.join(" ") ?? ""}`]));

  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(join(ARTIFACTS, `${name}.txt`), `${lines.length} of ${cases.length} cases differ\n${lines.join("\n")}\n`);

  return lines;
}

/** Small kana and the long vowel mark, class CJ: the engine takes them as ID, which is `line-break: normal` of CSS. The file has them as NS. */
const SMALL_KANA = /^[\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u3095\u3096\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30F5\u30F6\u30FC\u31F0-\u31FF\uFF67-\uFF70]/u;

/** Whether the character before a byte offset, without its marks, or the one after it is one of them. */
function besideKana(text: string, at: number): boolean {
  const bytes = Buffer.from(text);
  const before = [...bytes.subarray(0, at).toString("utf8").replace(/\p{M}+$/u, "")].at(-1) ?? "";

  return SMALL_KANA.test(before) || SMALL_KANA.test(bytes.subarray(at).toString("utf8"));
}

type LineDifferences = { readonly inCluster: number; readonly besideKana: number; readonly other: readonly string[] };

/** Sorts the cases whose line breaks differ by the reason, which has to explain every break of the case. */
function lineDifferences(cases: readonly BreakCase[], found: readonly (readonly number[])[], clusters: readonly (readonly number[])[]): LineDifferences {
  const reasons = cases.map(({ text, breaks }, index) => {
    const made = found[index] ?? [];
    const wanted = breaks.filter((at) => clusters[index]?.includes(at));
    const different = [...wanted.filter((at) => !made.includes(at)), ...made.filter((at) => !breaks.includes(at))];

    if (different.length > 0) return different.every((at) => besideKana(text, at)) ? "kana" : "other";

    return wanted.length < breaks.length ? "cluster" : "same";
  });

  return {
    inCluster: reasons.filter((reason) => reason === "cluster").length,
    besideKana: reasons.filter((reason) => reason === "kana").length,
    other: cases.flatMap(({ name }, index) => (reasons[index] === "other" ? [`${name} | engine ${found[index]?.join(" ") ?? ""}`] : [])),
  };
}

describe("UAX #14 and UAX #29", () => {
  test("[break-conformance] the breaks are those of the files, but for the cases that are known", async () => {
    const lines = breakCases(await textOf("unicode_line_break_test"));
    const clusters = breakCases(await textOf("unicode_grapheme_break_test"));
    const words = breakCases(await textOf("unicode_word_break_test"));

    expect([lines.length, clusters.length, words.length]).toEqual([19_338, 766, 1944]);

    expect(summary(differing("grapheme", clusters, await engineBreaks(clusters, CLUSTER_START)))).toEqual(NONE);

    // A line never ends inside a cluster, where UAX #14 on its own lets it: between a space and a combining mark, for one.
    const lineBreaks = await engineBreaks(lines, BREAK_BEFORE);

    differing("line", lines, lineBreaks);
    expect(lineDifferences(lines, lineBreaks, await engineBreaks(lines, CLUSTER_START))).toEqual({ inCluster: 1377, besideKana: 142, other: [] });

    const steps = await rawLab(words.map(({ text }) => ({ op: "segment", text })));

    const found = steps.map((line) => {
      // SAFETY: the tool's line for \`segment\` (engine/text-lab-cli/text_lab.cc).
      const { nextWord } = JSON.parse(line) as { readonly nextWord: readonly number[] };

      return nextWord.slice(0, -1);
    });

    // A word step does not stop before white space, so those breaks of the file are left out.
    const stops = words.map(({ text, breaks, name }) => ({
      name,
      text,
      breaks: breaks.filter((at) => !/^[\t-\r \u0085\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]/u.test(Buffer.from(text).subarray(at).toString("utf8"))),
    }));

    expect(summary(differing("word", stops, found))).toEqual(NONE);
  }, TIMEOUT_MS);

  test("[unicode-data-current] the checked-in table is what the pinned files give", async () => {
    const before = readFileSync(join("tools", "unicode", "bidi-table.json"), "utf8");
    const check = Bun.spawn(["bun", join("tools", "unicode", "gen-bidi.ts"), "--check"], { stdout: "pipe", stderr: "pipe" });

    expect([await check.exited, await check.stdout.text()]).toEqual([0, "tools/unicode/bidi-table.json is up to date\n"]);
    expect(readFileSync(join("tools", "unicode", "bidi-table.json"), "utf8")).toBe(before);
  }, TIMEOUT_MS);
});
