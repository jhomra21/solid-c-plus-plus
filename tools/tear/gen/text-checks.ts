/**
 * What the text rules hold a layout to, from the text alone: clusters by the JavaScript engine's segmenter, hard breaks by the list of
 * UAX #14, and order by the reference of UAX #9 (tools/unicode/bidi-reference.ts). Each check gives what is wrong, or undefined.
 */
import { readFileSync } from "node:fs";

import { bytesOf, clusterStarts, sliceBytes } from "../../e2e/text-lab.ts";
import { BIDI_TABLE, characterReader, readCharacterCase } from "../../unicode/bidi-data.ts";
import { orderLine, resolveLevels } from "../../unicode/bidi-reference.ts";
import { PLAIN_SPEC, PLAIN_STYLE } from "./text-spec.ts";

import type { Box, Carets, Line, Pair } from "../../e2e/text-lab.ts";
import type { BidiTable, CharacterCase } from "../../unicode/bidi-data.ts";
import type { Character } from "../../unicode/bidi-reference.ts";
import type { LineSpec, TextCase } from "./text-spec.ts";

export type Problem = string | undefined;

const HARD_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/gu;
const HANGING = /^[\t \u1680\u2000-\u2006\u2008-\u200A\u205F\u3000]$/u;

/** The byte offset after each hard break. */
export const hardBreakEnds = (text: string): number[] => [...text.matchAll(HARD_BREAK)].map(({ 0: found, index }) => bytesOf(text.slice(0, index + found.length)));

/** The clusters of a text as pairs of byte offsets. */
export function clustersOf(text: string): Pair[] {
  const starts = [...clusterStarts(text)];

  return starts.slice(1).map((end, index) => [starts[index] ?? 0, end]);
}

/** The first problem of a list of checks. */
export function firstOf<T>(items: readonly T[], check: (item: T, index: number) => Problem): Problem {
  for (const [index, item] of items.entries()) {
    const problem = check(item, index);

    if (problem !== undefined) return problem;
  }

  return undefined;
}

/** The clusters of a line without its hard break and the white space that hangs at its end. */
export function visibleClusters(text: string, line: Line): Pair[] {
  const inside = clustersOf(text).filter(([start, end]) => start >= line.start && end <= line.end);
  const last = inside.findLastIndex(([start, end]) => !HANGING.test(sliceBytes(text, start, end)) && hardBreakEnds(sliceBytes(text, start, end)).length === 0);

  return inside.slice(0, last + 1);
}

/** A line may be wider than the box for one cluster, or for one glyph of several: no line can split them. */
function cannotBeSplit(text: string, line: Line): boolean {
  return line.glyphs.length === 1 || visibleClusters(text, line).length <= 1;
}

/** `wrap-fits` for one line. Also that a line which fits is inside the box, wherever it is aligned. */
export function lineFits(text: string, { width, wrap, overflow }: LineSpec, line: Line): Problem {
  const bounded = wrap === "wrap" || overflow === "ellipsis";

  if (width === null || !bounded) return undefined;

  if (line.width > width) return cannotBeSplit(text, line) ? undefined : `line ${line.start} to ${line.end} is ${line.width} px wide in a box of ${width}`;

  return line.x >= 0 && line.x + line.width <= width ? undefined : `line ${line.start} to ${line.end} is at ${line.x} to ${line.x + line.width} in a box of ${width}`;
}

/** The offsets a caret can have on a line: every cluster edge of what the line shows. */
function edgesOf(text: string, line: Line): number[] {
  const breaks = hardBreakEnds(text);
  const clusters = clustersOf(text).filter(([start, end]) => start >= line.start && end <= line.end && !breaks.includes(end));

  return [...new Set([line.start, ...clusters.map(([, end]) => end)])];
}

/** Whether a line that says so leaves text out, and one that does not leaves none. `next` is where the line after it starts. */
function lineEnds(text: string, line: Line, next: number | undefined): Problem {
  const size = bytesOf(text);
  const breaks = hardBreakEnds(text);

  if (!line.truncated) return line.end === (next ?? size) ? undefined : `a line ends at ${line.end}, and the next text shown is at ${next ?? "the end"}`;

  // An ellipsis may leave out the end of its paragraph, and no more when a line follows.
  if (next !== undefined) return next > line.end && next === breaks.find((at) => at > line.end) ? undefined : `a line cut at ${line.end} is followed by one at ${next}`;

  // A cap can leave out only the empty line after the last hard break.
  return line.end < size || breaks.includes(size) ? undefined : "the last line says that it leaves text out, and it has the whole end";
}

/** `wrap-covers`: the lines hold every byte once and in order, and each line shows every cluster it holds. */
export function linesCover(text: string, made: Carets): Problem {
  if (made.lines[0]?.start !== 0) return "the first line does not start at 0";

  if (made.truncated !== made.lines.some((line) => line.truncated)) return `the layout says ${made.truncated} for truncated, and its lines do not`;

  return firstOf(made.lines, (line, index) => {
    const problem = lineEnds(text, line, made.lines[index + 1]?.start);

    if (problem !== undefined) return problem;
    const stops = [...new Set(made.stops[index]?.map(([offset]) => offset))].toSorted((a, b) => a - b).join(" ");
    const edges = edgesOf(text, line).join(" ");

    return stops === edges ? undefined : `line ${line.start} to ${line.end} shows the cluster edges ${stops}, and it has ${edges}`;
  });
}

/** `mandatory-breaks-hold`: a line starts after each hard break, up to where a cap ends the layout, and no line has one inside. */
export function breaksHold(text: string, lines: readonly Line[]): Problem {
  const starts = new Set(lines.map((line) => line.start));
  const last = lines.at(-1);

  return firstOf(hardBreakEnds(text), (at) => {
    if (lines.some((line) => line.start < at && at < line.end)) return `a line has the hard break before ${at} inside`;

    return starts.has(at) || (last?.truncated === true && at > last.start) ? undefined : `no line starts after the hard break before ${at}`;
  });
}

// SAFETY: the file is written by tools/unicode/gen-bidi.ts, whose check runs in CI.
const TABLE = JSON.parse(readFileSync(BIDI_TABLE, "utf8")) as BidiTable;

const characterOf = characterReader(TABLE);

/** The bytes each character starts at, and the end. */
function offsetsOf(text: string): number[] {
  const offsets = [0];

  for (const each of text) offsets.push((offsets.at(-1) ?? 0) + bytesOf(each));

  return offsets;
}

/** A line of BidiCharacterTest.txt as a case, with the order the file gives. */
export type OrderCase = { readonly given: TextCase; readonly order: readonly number[] | undefined };

export const FILE_CASES: readonly OrderCase[] = TABLE.cases.flatMap((line) => {
  const found: CharacterCase | undefined = readCharacterCase(line);

  // A paragraph separator is a hard break, so the text after it is a paragraph of its own here.
  if (found === undefined || found.points.slice(0, -1).some((point) => characterOf(point).type === "B")) return [];
  const points = characterOf(found.points.at(-1) ?? 0).type === "B" ? found.points.slice(0, -1) : found.points;
  const text = String.fromCodePoint(...points);

  return [{ given: { text, style: { ...PLAIN_STYLE, direction: found.direction }, spec: PLAIN_SPEC }, order: found.order.filter((index) => index < points.length) }];
});

/** The characters of a line from left to right, as byte offsets: of the file when it gives them, and of the reference. */
function wantedOrder({ given, order }: OrderCase, line: Line): number[] {
  const offsets = offsetsOf(given.text);

  if (order !== undefined) return order.map((index) => offsets[index] ?? 0);
  const breaks = hardBreakEnds(given.text);
  const from = breaks.findLast((at) => at <= line.start) ?? 0;
  const to = breaks.find((at) => at > from) ?? bytesOf(given.text);
  const characters: Character[] = [...sliceBytes(given.text, from, to)].map((each) => characterOf(each.codePointAt(0) ?? 0));
  const start = offsets.indexOf(line.start) - offsets.indexOf(from);
  const end = offsets.indexOf(line.end) - offsets.indexOf(from);

  return orderLine(characters, resolveLevels(characters, given.style.direction), start, end).order.map((index) => offsets[index + offsets.indexOf(from)] ?? 0);
}

/** `bidi-levels-match-reference` for one line: its clusters' boxes, in the wanted order, are side by side from left to right. */
export function orderHolds(each: OrderCase, line: Line, clusters: readonly Pair[], boxes: readonly (readonly Box[])[]): Problem {
  const order = [...new Set(wantedOrder(each, line).map((offset) => clusters.findIndex(([start, end]) => offset >= start && offset < end)))];

  const placed = order.flatMap((cluster) => {
    const box = boxes[cluster]?.[0];

    return box === undefined ? [] : [{ cluster, x: box[0], end: box[0] + box[2] }];
  });

  return firstOf(placed.slice(1), (right, index) => {
    const left = placed[index];

    return left === undefined || left.end === right.x ? undefined : `on the line from ${line.start}, the cluster at ${clusters[right.cluster]?.[0]} is at x ${right.x}, and the one before it, at ${clusters[left.cluster]?.[0]}, ends at ${left.end}`;
  });
}

/** `caret-on-boundary`: every offset the engine gives is a cluster edge, and an offset inside a cluster counts as its start. */
export function caretsOnEdges(text: string, made: Carets): Problem {
  const edges = new Set(clusterStarts(text));
  const given = [...made.lines.flatMap((line) => [line.start, line.end]), ...made.stops.flat().map(([offset]) => offset), ...made.hits.map(([offset]) => offset)];
  const inside = given.find((offset) => !edges.has(offset));

  if (inside !== undefined) return `the engine gives offset ${inside}, which is inside a cluster`;
  let start = 0;

  return firstOf(made.downstream.slice(0, bytesOf(text)), (caret, offset) => {
    if (edges.has(offset)) start = offset;
    const wanted = made.downstream[start]?.join();
    const upstream = start === offset ? wanted : made.upstream[offset]?.join();

    return caret.join() === wanted && upstream === wanted ? undefined : `the caret at ${offset} is at ${caret.join()} and ${upstream}, not at its cluster's ${wanted}`;
  });
}
