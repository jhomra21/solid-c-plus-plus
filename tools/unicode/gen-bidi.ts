/**
 * Writes tools/unicode/bidi-table.json from the pinned files of UAX #9: what the tear rule about bidirectional text needs, for CI jobs
 * that download nothing. The whole files are read by tools/e2e/text-conformance.test.ts.
 */
import { emit, pinned, pinOf } from "../zones/pinned.ts";

import { BIDI_TABLE, readBidiClasses, readBrackets } from "./bidi-data.ts";

const CASES = 400;

const textOf = async (name: string): Promise<string> => (await pinned(name)).toString("utf8");

/** Ranges in order of their importance, as one list in the order of the code points, neighbours joined. */
function flattened(ranges: readonly (readonly [number, number, string])[]): [number, number, string][] {
  const edges = [...new Set(ranges.flatMap(([first, last]) => [first, last + 1]))].toSorted((a, b) => a - b);
  const made: [number, number, string][] = [];

  for (const [index, first] of edges.entries()) {
    const next = edges[index + 1];
    const name = ranges.findLast((range) => first >= range[0] && first <= range[1])?.[2];

    if (next === undefined || name === undefined) continue;
    const last = made.at(-1);

    if (last !== undefined && last[2] === name && last[1] === first - 1) last[1] = next - 1;
    else made.push([first, next - 1, name]);
  }

  return made;
}

/** Cases from the whole file, a fixed step apart. */
function sampled(text: string): string[] {
  const all = text.split("\n").filter((line) => /^[0-9A-F]/u.test(line));
  const step = Math.floor(all.length / CASES);

  return all.filter((_, index) => index % step === 0).slice(0, CASES).map((line) => line.trim());
}

const table = {
  version: pinOf("unicode_bidi_class").version,
  classes: flattened(readBidiClasses(await textOf("unicode_bidi_class"))),
  brackets: readBrackets(await textOf("unicode_bidi_brackets")),
  cases: sampled(await textOf("unicode_bidi_character_test")),
};

const content = `{\n${Object.entries(table).map(([name, value]) => `  ${JSON.stringify(name)}: ${Array.isArray(value) ? `[\n${value.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]` : JSON.stringify(value)}`).join(",\n")}\n}\n`;

process.exitCode = emit(BIDI_TABLE, content, "text:generate");
