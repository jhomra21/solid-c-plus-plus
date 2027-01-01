/**
 * End-to-end test of the carets, hits and selection rectangles of a layout (Phase 3 M1, plans/phase-3-design.md, 4.1.3, 4.4.1 and
 * 4.4.2): the real scx-text-lab-cli asks Layout for them and prints what it gave, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). The generated rules over the same calls are in
 * tools/tear/props/text-layout.prop.test.ts; how those can fail is in tools/tear/README.md.
 *
 * Caret stops:
 *
 *  1. A cluster holds a caret: inside a letter and its marks, a joined emoji, a flag, a conjunct or CR LF. [rule:caret-on-boundary]
 *     [stops-skip-clusters]
 *  2. A cluster edge has no stop, so the caret jumps over a letter; or the stops of a line are not in order of x. [stops-at-every-edge]
 *  3. A ligature has stops at its ends only, or its letters get places outside it or in the wrong order. [stops-inside-ligature]
 *  4. At a direction boundary one offset has one stop and not two, the two have the wrong affinity, or a neighbour's stop at the same
 *     place is merged although its offset differs. [split-caret]
 *  5. The glyphs and the stops disagree: a stop is not where its letter's glyph starts, so the caret stands inside a letter.
 *     [stops-match-glyphs]
 *  6. White space that hangs has no stops, or they are on the wrong side in a right-to-left line. [stops-in-hanging-space]
 *  7. An empty line, the line after a final hard break, the empty text or a text of controls without glyphs has no stop, or it is not
 *     at the side its paragraph starts on. [stops-of-empty-lines]
 *  8. A line cut by an ellipsis has stops for the text that is not shown, or for the ellipsis, or the one of a line with nothing but the
 *     ellipsis is on the wrong side of it. [stops-of-cut-lines]
 *  9. The stops of an aligned line, or of a line after the first, are relative to the line and not to the layout.
 *     [stops-follow-alignment]
 *
 * Carets:
 *
 * 10. At a soft wrap the two affinities of the offset give one line: the caret cannot be at the end of a line, or not at the start of
 *     the next. After a hard break the upstream affinity gives the line before the break. [affinity-at-soft-wrap]
 * 11. An offset inside a cluster or a code point, inside CR LF, past the end, or in text that is left out gives a caret between
 *     boundaries, no line, or a read past the end. [wild-offsets]
 * 12. caret_rect is not as high as its line, is at the wrong line, or has no width. [caret-rect]
 *
 * Hits:
 *
 * 13. A hit left, right, above or below the text is not on the nearest line and stop, or the largest and smallest coordinates
 *     overflow. [hit-outside]
 * 14. A hit in the middle of a letter goes to the wrong edge, in either direction, or a place exactly between two stops depends on the
 *     order of the list. [hit-nearest-edge]
 * 15. Hitting a caret's own rectangle gives a caret at another place. [hit-is-at-caret]
 *
 * Selection rectangles:
 *
 * 16. A selection over several lines misses a line, or covers white space or alignment beside the text. [selection-over-lines]
 * 17. Across a direction boundary a contiguous byte range is one rectangle that covers text outside it, or has rectangles that
 *     overlap, touch without being joined, or leave a letter out. [selection-over-bidi]
 * 18. An empty range gives a rectangle, a reversed range gives nothing, or an end inside a cluster cuts it. [selection-edges]
 * 19. Two ranges that meet overlap, or leave a gap between them. [selection-parts-meet]
 *
 * All of them:
 *
 * 20. A call after the shape was evicted gives other numbers, or keeps memory over the budget. [carets-after-eviction]
 * 21. A caret in a long text costs a pass over the whole text, by lines or by paragraphs. [caret-cost]
 * 22. Asking for a caret changes the layout, its glyphs, or what a later layout call answers. [carets-change-nothing]
 *
 * segment.h and the libraries:
 *
 * 23. A word or cluster step in a long text reads or copies all of it, and not its paragraph only. [segment-cost]
 * 24. Paragraphs found backward from an offset are not the ones found from the start of the text (CR LF cut in half, a hard break of two
 *     or three bytes, an offset at the very end). [segment-paragraphs]
 * 25. The reference for the bidirectional algorithm is wrong, so the rule that compares with it proves nothing. [bidi-reference-proven]
 * 26. The engine gives another order than the Unicode conformance data. [bidi-conformance]
 * 27. Line, cluster or word boundaries differ from the conformance data of libunibreak's Unicode version and nobody knows where.
 *     [break-conformance]
 * 28. The checked-in tables made from the data files are not what the pinned files give. [unicode-data-current]
 */
import { describe, expect, test } from "bun:test";

import { bytesOf, carets, caretsOf, clusterStarts, DOWNSTREAM, FONTS, layoutOf, layouts, rawLab, sliceBytes, statsOf, UPSTREAM } from "./text-lab.ts";

import type { Box, Carets, Operation, Pair, Stop, Style } from "./text-lab.ts";

const TIMEOUT_MS = 120_000;
const FACES = { fonts: [FONTS.inter, FONTS.tinos, FONTS.amiri] };
const MAX_BYTES = 1_048_576;
const LARGEST = 2_147_483_647;
const HEBREW = "\u05D0\u05D1\u05D2";

/** Each with the styles that make it interesting. */
const SAMPLES: readonly (readonly [string, string, readonly Style[]])[] = [
  ["latin", "The quick brown fox jumps", [{}, { width: 60 }, { width: 0 }, { width: 200, align: "center" }, { width: 60, align: "end" }]],
  ["mixed", `He said ${HEBREW} 12 (twice) and \u0633\u0644\u0627\u0645 too.`, [{}, { width: 70 }, { direction: "rtl" }, { direction: "rtl", width: 70 }]],
  ["hebrew", `${HEBREW}  ${HEBREW} 45 ${HEBREW}`, [{}, { width: 40 }, { direction: "ltr", width: 40 }]],
  ["arabic", "\u0627\u0644\u0633\u0644\u0627\u0645 \u0639\u0644\u064A\u0643\u0645", [{}, { width: 30 }]],
  ["clusters", "e\u0301a\u0308 \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7} x", [{}, { width: 30 }]],
  ["breaks", "one\r\n\r\ntwo  \n\nthree\n", [{}, { width: 20 }, { direction: "rtl", width: 90 }]],
  ["spaces", "   a   b   ", [{}, { width: 15 }, { wrap: "none" }]],
  ["controls", `a\u202E bc \u202C${HEBREW}\u2067 de \u2069 f\u200B`, [{}, { width: 40 }]],
  ["cut", "several words that do not fit", [{ width: 80, max_lines: 1, overflow: "ellipsis" }, { width: 80, max_lines: 2 }, { width: 80, wrap: "none", overflow: "ellipsis" }]],
];

/** A point to hit, and the line it is on. */
type Probe = { readonly index: number; readonly point: Pair };

const ALL = SAMPLES.flatMap(([name, text, styles]) => styles.map((style) => ({ name: `${name} ${JSON.stringify(style)}`, text, style })));

const nth = <Item>(items: readonly Item[], index: number): Item => {
  const item = items.at(index);

  if (item === undefined) throw new Error(`no item ${index} of ${items.length}`);

  return item;
};

async function caretsIn(text: string, style: Style = {}, points: readonly Pair[] = [], ranges: readonly Pair[] = []): Promise<Carets> {
  return nth(await carets([caretsOf(text, style, points, ranges)], FACES), 0);
}

const endsOf = (boxes: readonly Box[]): number[][] => boxes.map(([x, y, width]) => [x, y, x + width]);

/** Every stop of a layout with the index of its line. */
const placesOf = (made: Carets): { readonly line: number; readonly stop: Stop }[] => made.stops.flatMap((stops, line) => stops.map((stop) => ({ line, stop })));

describe("caret stops", () => {
  test("[stops-skip-clusters] no stop is inside a cluster, CR LF or a joined emoji", async () => {
    for (const { name, text, style } of ALL) {
      const edges = clusterStarts(text);

      for (const { stop } of placesOf(await caretsIn(text, style))) expect(edges.has(stop[0]), `${name}: ${stop.join()}`).toBe(true);
    }
  }, TIMEOUT_MS);

  test("[stops-at-every-edge] every cluster edge of a line has a stop on both sides, and they go from left to right", async () => {
    for (const { name, text, style } of ALL) {
      const made = await caretsIn(text, style);

      for (const [index, line] of made.lines.entries()) {
        const stops = nth(made.stops, index);
        const shown = line.start + bytesOf(sliceBytes(text, line.start, line.end).replace(/(\r\n|\n)$/u, ""));
        const edges = [...clusterStarts(text)].filter((at) => at >= line.start && at <= shown);

        expect([...new Set(stops.map(([offset]) => offset))].toSorted((a, b) => a - b), name).toEqual(edges);
        expect(stops.map(([, , x]) => x), name).toEqual(stops.map(([, , x]) => x).toSorted((a, b) => a - b));
      }
    }
  }, TIMEOUT_MS);

  test("[stops-inside-ligature] the letters of a ligature share its width evenly, in the order they are read", async () => {
    // This face has one glyph for the three letters, so two stops are inside it.
    const only = { fonts: [FONTS.notoBold] };
    const [drawn] = await layouts([layoutOf("ffi")], only);

    expect(drawn?.lines[0]?.glyphs.length).toBe(1);

    for (const [text, order] of [["ffi", [0, 1, 2, 3]], ["\u202Effi", [0, 3, 6, 5, 4, 3]]] as const) {
      const stops = nth(nth(await carets([caretsOf(text)], only), 0).stops, 0);
      const xs = stops.slice(-4).map(([, , x]) => x);
      const step = (nth(xs, 3) - nth(xs, 0)) / 3;

      expect(stops.map(([offset]) => offset)).toEqual([...order]);
      expect(step).toBeGreaterThan(3);

      for (const [index, x] of xs.entries()) expect(Math.abs(x - nth(xs, 0) - (index * step))).toBeLessThanOrEqual(1);
    }
  }, TIMEOUT_MS);

  test("[split-caret] where the direction changes an offset has a place on each side", async () => {
    // Shown as: a b 2 1 0 c d, with the offsets 0 1 | 7 5 3.
    const [stops] = (await caretsIn(`ab${HEBREW}cd`)).stops;
    const order = (stops ?? []).map(([offset, affinity]) => [offset, affinity]);

    expect(order).toEqual([
      [0, DOWNSTREAM], [1, DOWNSTREAM], [2, UPSTREAM], [8, UPSTREAM], [6, DOWNSTREAM], [4, DOWNSTREAM], [2, DOWNSTREAM], [8, DOWNSTREAM], [9, DOWNSTREAM], [10, UPSTREAM],
    ]);
    const at = (offset: number, affinity: number): number | undefined => stops?.find((stop) => stop[0] === offset && stop[1] === affinity)?.[2];

    // Both edges of the Hebrew word are two offsets each.
    expect(at(2, UPSTREAM)).toBe(at(8, UPSTREAM));
    expect(at(2, DOWNSTREAM)).toBe(at(8, DOWNSTREAM));
    expect(at(2, UPSTREAM)).toBeLessThan(at(2, DOWNSTREAM) ?? 0);
  }, TIMEOUT_MS);

  test("[stops-match-glyphs] each letter's ink is between its two stops", async () => {
    for (const text of ["The quick brown fox", `ab ${HEBREW} cd`, `${HEBREW}  ${HEBREW} xyz`]) {
      for (const style of [{}, { width: 60 }, { width: 60, align: "center" }] as const) {
        const [line, drawn] = await rawLab([caretsOf(text, style), layoutOf(text, style)], FACES);
        // SAFETY: the tool's lines for these two operations (engine/text-lab-cli/text_lab.cc).
        const [made, layout] = [JSON.parse(line ?? "") as Carets, JSON.parse(drawn ?? "") as Carets];

        for (const [index, { glyphs, x: origin }] of layout.lines.entries()) {
          const stops = nth(made.stops, index).map(([, , x]) => x);
          const edges = [...new Set(stops)];
          // Each letter has one glyph here and white space has none, so a glyph's cell is the one its middle is in.
          const cells = glyphs.map(([x, , width]) => edges.findLastIndex((edge) => edge <= origin + x + (width / 2)));

          expect(new Set(cells).size, text).toBe(glyphs.length);
          expect(cells, text).toEqual(cells.toSorted((a, b) => a - b));
          expect(Math.min(...cells), text).toBeGreaterThanOrEqual(0);
          expect(Math.max(...cells), text).toBeLessThan(edges.length - 1);
        }
      }
    }
  }, TIMEOUT_MS);

  test("[stops-in-hanging-space] spaces that hang have stops past the end of their line, on its side", async () => {
    const right = nth((await caretsIn("ab   cd", { width: 24 })).stops, 0);
    const left = await caretsIn(`${HEBREW}   ${HEBREW}`, { width: 24 });
    const rtl = nth(left.stops, 0);

    expect(right.map(([offset]) => offset)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(nth(right, -1)[2]).toBeGreaterThan(24);
    expect(rtl.map(([offset]) => offset)).toEqual([9, 8, 7, 6, 4, 2, 0]);
    expect(nth(rtl, 0)[2]).toBeLessThan(0);
    expect(nth(rtl, -1)[2]).toBe(24);
  }, TIMEOUT_MS);

  test("[stops-of-empty-lines] a line without text has one stop, where its text would start", async () => {
    const only = async (text: string, style: Style): Promise<(readonly (readonly Stop[])[])> => (await caretsIn(text, style)).stops;

    expect(await only("", {})).toEqual([[[0, DOWNSTREAM, 0]]]);
    expect(await only("", { width: 50, align: "right" })).toEqual([[[0, DOWNSTREAM, 50]]]);
    expect(await only("", { width: 50, direction: "rtl" })).toEqual([[[0, DOWNSTREAM, 50]]]);
    expect((await only("a\n\r\nb\n", {})).map((stops) => stops.map(([offset]) => offset))).toEqual([[0, 1], [2], [4, 5], [6]]);
    // A control has no width, and both its sides are places.
    expect(await only("\u2066", {})).toEqual([[[0, DOWNSTREAM, 0], [3, UPSTREAM, 0]]]);
    // An empty paragraph has no letter to take a direction from.
    expect(nth(await only(`${HEBREW}\n`, { width: 50 }), 1)).toEqual([[7, DOWNSTREAM, 0]]);
  }, TIMEOUT_MS);

  test("[stops-of-cut-lines] a cut line has stops for the text it shows and none for the ellipsis", async () => {
    for (const text of ["several words that do not fit", `${HEBREW} ${HEBREW} ${HEBREW} ${HEBREW}`]) {
      for (const style of [{ max_lines: 1 }, { wrap: "none" }] as const) {
        const made = await caretsIn(text, { ...style, width: 70, overflow: "ellipsis" });
        const line = nth(made.lines, 0);
        const stops = nth(made.stops, 0);
        const xs = stops.map(([, , x]) => x);

        expect(line.end).toBeLessThan(bytesOf(text));
        expect(Math.max(...stops.map(([offset]) => offset))).toBe(line.end);
        // The ellipsis takes the rest of the line, on the left of a right-to-left one.
        expect((nth(xs, -1) - nth(xs, 0))).toBeLessThan(line.width - 5);
        expect(line.rtl ? nth(xs, -1) : nth(xs, 0)).toBe(line.rtl ? line.x + line.width : line.x);
      }

      // No letter fits, and the place is still the one where the text would start.
      const none = await caretsIn(text, { width: 0, wrap: "none", overflow: "ellipsis" });
      const line = nth(none.lines, 0);

      expect(line.width).toBeGreaterThan(0);
      expect(none.stops).toEqual([[[0, DOWNSTREAM, line.rtl ? line.x + line.width : line.x]]]);
    }
  }, TIMEOUT_MS);

  test("[stops-follow-alignment] stops are where the aligned line is", async () => {
    for (const align of ["left", "center", "right"] as const) {
      const made = await caretsIn("ab cd", { width: 30, align });

      expect(made.lines.length).toBe(2);

      for (const [index, line] of made.lines.entries()) {
        const stops = nth(made.stops, index);

        expect(nth(stops, 0)[2]).toBe(line.x);
        expect(Math.abs((stops.find(([offset]) => offset === line.start + 2)?.[2] ?? 0) - (line.x + line.width))).toBeLessThanOrEqual(1);
      }
    }
  }, TIMEOUT_MS);
});

describe("carets", () => {
  test("[affinity-at-soft-wrap] the offset of a wrap is at the end of one line and at the start of the next", async () => {
    const wrapped = await caretsIn("ab cd", { width: 30 });
    const end = nth(nth(wrapped.stops, 0), -1)[2];

    expect(nth(wrapped.upstream, 3)).toEqual([0, end, 0, 1, nth(wrapped.lines, 1).top]);
    expect(nth(wrapped.downstream, 3).slice(0, 2)).toEqual([1, 0]);

    for (const mark of ["\n", "\r\n", "\u2028", "\u0085"]) {
      const broken = await caretsIn(`ab${mark}cd`);
      const after = 2 + bytesOf(mark);

      expect([nth(broken.upstream, after)[0], nth(broken.downstream, after)[0]]).toEqual([1, 1]);
      expect([nth(broken.upstream, 2)[0], nth(broken.downstream, 2)[0]]).toEqual([0, 0]);
    }
  }, TIMEOUT_MS);

  test("[wild-offsets] an offset that no caret can have is taken for the cluster's start, or the end of what is shown", async () => {
    const same = (made: Carets, wild: number, good: number): void => {
      for (const list of [made.upstream, made.downstream]) expect(nth(list, wild)).toEqual(nth(made.downstream, good));
    };

    const family = await caretsIn("a\u{1F468}\u200D\u{1F469}b");

    for (let offset = 2; offset < 12; offset += 1) same(family, offset, 1);
    const end = bytesOf("a\u{1F468}\u200D\u{1F469}b");

    same(family, end + 1, end);
    same(family, end + 2, end);
    same(await caretsIn("ab\r\ncd"), 3, 2);

    const cut = await caretsIn("several words that do not fit", { width: 80, max_lines: 1, overflow: "ellipsis" });

    for (let offset = nth(cut.lines, 0).end; offset < cut.downstream.length; offset += 1) same(cut, offset, nth(cut.lines, 0).end);
    const wild = await caretsIn("ab", {}, [], [[0, LARGEST], [-1, 1]]);

    expect(endsOf(nth(wild.selections, 0))).toEqual([[0, 0, nth(nth(wild.stops, 0), -1)[2]]]);
  }, TIMEOUT_MS);

  test("[caret-rect] a caret is at its stop, one pixel wide and as high as the line it is on", async () => {
    for (const { name, text, style } of ALL) {
      for (const line_height of [0, 40]) {
        const made = await caretsIn(text, { ...style, line_height });
        const height = made.size[1] / made.lines.length;

        for (const { line, stop: [offset, affinity, x] } of placesOf(made)) {
          const [on, ...box] = nth(affinity === UPSTREAM ? made.upstream : made.downstream, offset);

          expect([on, ...box], `${name}: ${offset}`).toEqual([line, x, nth(made.lines, line).top, 1, height]);
        }
      }
    }
  }, TIMEOUT_MS);
});

describe("hits", () => {
  test("[hit-outside] a point outside the text is on the nearest line, at the nearest end", async () => {
    const points: Pair[] = [[-50, 5], [500, 5], [-50, -50], [500, 500], [-LARGEST, -LARGEST], [LARGEST, LARGEST], [LARGEST, -LARGEST], [-LARGEST, LARGEST]];
    const latin = await caretsIn("ab cd", { width: 30 }, points);
    const hebrew = await caretsIn(`${HEBREW} ${HEBREW}`, { width: 30 }, points);

    expect(latin.hits).toEqual([[0, DOWNSTREAM], [3, UPSTREAM], [0, DOWNSTREAM], [5, UPSTREAM], [0, DOWNSTREAM], [5, UPSTREAM], [3, UPSTREAM], [3, DOWNSTREAM]]);
    expect(hebrew.hits).toEqual([[7, UPSTREAM], [0, DOWNSTREAM], [7, UPSTREAM], [7, DOWNSTREAM], [7, UPSTREAM], [7, DOWNSTREAM], [0, DOWNSTREAM], [13, UPSTREAM]]);
  }, TIMEOUT_MS);

  test("[hit-nearest-edge] a point goes to the nearer edge of its letter, and the middle to the right one", async () => {
    for (const { name, text, style } of ALL) {
      const made = await caretsIn(text, style);
      const points = made.lines.flatMap((line, index) => Array.from({ length: 90 }, (_, x): Probe => ({ index, point: [x - 10, line.top + 1] })));
      const { hits } = await caretsIn(text, style, points.map(({ point }) => point));

      for (const [at, { index, point: [x] }] of points.entries()) {
        const stops = nth(made.stops, index);
        const near = Math.min(...stops.map((stop) => Math.abs(stop[2] - x)));
        const best = stops.filter((stop) => Math.abs(stop[2] - x) === near).map((stop) => stop[2]);
        const [offset, affinity] = nth(hits, at);
        const hit = stops.find((stop) => stop[0] === offset && stop[1] === affinity);

        expect(hit?.[2], `${name} at ${x}`).toBe(Math.max(...best));
      }
    }
  }, TIMEOUT_MS);

  test("[hit-is-at-caret] hitting a caret's rectangle gives a caret at the same place", async () => {
    for (const { name, text, style } of ALL) {
      const made = await caretsIn(text, style);
      const places = placesOf(made).map(({ line, stop }): Pair => [stop[2], nth(made.lines, line).top]);
      const { hits } = await caretsIn(text, style, places);

      for (const [index, [offset, affinity]] of hits.entries()) {
        const box = nth(affinity === UPSTREAM ? made.upstream : made.downstream, offset);

        expect(box.slice(1, 3), name).toEqual([...nth(places, index)]);
      }
    }
  }, TIMEOUT_MS);
});

describe("selection rectangles", () => {
  test("[selection-over-lines] each line has a rectangle from the first selected letter to the last", async () => {
    const text = "ab cd\n\nef gh";
    const made = await caretsIn(text, { width: 30, align: "center" }, [], [[1, 11]]);
    const height = nth(made.lines, 1).top;
    const x = (line: number, offset: number): number => nth(made.stops, line).find((stop) => stop[0] === offset)?.[2] ?? Number.NaN;

    expect(made.lines.length).toBe(5);
    // The empty line has nothing to cover.
    expect(endsOf(nth(made.selections, 0))).toEqual([[x(0, 1), 0, x(0, 3)], [x(1, 3), height, x(1, 5)], [x(3, 7), 3 * height, x(3, 10)], [x(4, 10), 4 * height, x(4, 11)]]);
    expect(nth(made.selections, 0).every((box) => box[3] === height)).toBe(true);
  }, TIMEOUT_MS);

  test("[selection-over-bidi] a range over a direction boundary has one rectangle for each stretch, and none overlap", async () => {
    const half = await caretsIn(`ab${HEBREW}cd`, {}, [], [[1, 4], [0, 10], [4, 9], [2, 8]]);
    const x = (offset: number, affinity: number): number => nth(half.stops, 0).find((stop) => stop[0] === offset && stop[1] === affinity)?.[2] ?? Number.NaN;

    expect(half.selections.map((boxes) => endsOf(boxes).map(([from, , to]) => [from, to]))).toEqual([
      [[x(1, DOWNSTREAM), x(2, UPSTREAM)], [x(4, DOWNSTREAM), x(2, DOWNSTREAM)]],
      [[x(0, DOWNSTREAM), x(10, UPSTREAM)]],
      [[x(8, UPSTREAM), x(4, DOWNSTREAM)], [x(8, DOWNSTREAM), x(9, DOWNSTREAM)]],
      [[x(8, UPSTREAM), x(2, DOWNSTREAM)]],
    ]);

    for (const { name, text, style } of ALL) {
      const edges = [...clusterStarts(text)];
      const ranges = edges.flatMap((from, index) => edges.slice(index + 1).map((to): Pair => [from, to]));

      for (const boxes of (await caretsIn(text, style, [], ranges)).selections) {
        for (const [index, [left, top]] of boxes.entries()) {
          const before = boxes[index - 1];

          expect(before === undefined || before[1] < top || (before[1] === top && before[0] + before[2] < left), name).toBe(true);
        }

        expect(boxes.every((box) => box[2] > 0)).toBe(true);
      }
    }
  }, TIMEOUT_MS);

  test("[selection-edges] an empty range covers nothing, and one backward the same as forward", async () => {
    const made = await caretsIn("ae\u0301b", {}, [], [[1, 1], [4, 1], [1, 4], [1, 3], [2, 4], [2, 3], [0, 99]]);
    const [empty, backward, forward, short, late, inside, all] = made.selections;

    expect(empty).toEqual([]);
    expect(backward).toEqual(forward ?? []);
    expect(forward?.length).toBe(1);
    // An end inside the cluster is at its start.
    expect([short, inside]).toEqual([[], []]);
    expect(late).toEqual(forward ?? []);
    expect(endsOf(all ?? [])).toEqual([[0, 0, nth(nth(made.stops, 0), -1)[2]]]);
  }, TIMEOUT_MS);

  test("[selection-parts-meet] two ranges that meet cover what the range of both does, once", async () => {
    const pixels = (boxes: readonly Box[]): string[] => boxes.flatMap(([x, y, width]) => Array.from({ length: width }, (_, index) => `${x + index},${y}`)).toSorted();

    for (const { name, text, style } of ALL) {
      const edges = [...clusterStarts(text)];
      const size = bytesOf(text);
      const { selections } = await caretsIn(text, style, [], edges.flatMap((at): Pair[] => [[0, at], [at, size]]));
      const whole = pixels(nth(selections, 1));

      for (let index = 0; index < selections.length; index += 2) expect(pixels([...nth(selections, index), ...nth(selections, index + 1)]), name).toEqual(whole);
    }
  }, TIMEOUT_MS);
});

describe("the caret queries and the cache", () => {
  const frame: Operation = { op: "frame", value: 1 };
  const stats: Operation = { op: "stats" };

  test("[carets-after-eviction] carets are the same after the shape was dropped, and the budget holds", async () => {
    for (const { name, text, style } of ALL) {
      const ask = caretsOf(text, style, [[20, 20]], [[1, 9]]);
      const lines = await rawLab([ask, { op: "budget", value: 0 }, frame, frame, ask, stats, frame, stats], FACES);

      expect(nth(lines, 4), name).toBe(nth(lines, 0));
      expect(statsOf(nth(lines, 5)).misses, name).toBeGreaterThan(statsOf(nth(lines, 1)).misses);
      expect(statsOf(nth(lines, 7)).bytes, name).toBe(0);
    }
  }, TIMEOUT_MS);

  test("[caret-cost] carets, hits and selections in a long text walk their own lines", async () => {
    const line = "a few words in a line of text ";

    // One paragraph of 35,000 lines, and 35,000 of one line. Every query of 20,000 that walked the text would end after the test's time.
    for (const text of [line.repeat(35_000).slice(0, MAX_BYTES), `${line.trim()}\n`.repeat(35_000).slice(0, MAX_BYTES)]) {
      const points = Array.from({ length: 20_000 }, (_, index): Pair => [50, index * 30]);
      const ranges = Array.from({ length: 20_000 }, (_, index): Pair => [index * 50, (index * 50) + 40]);
      const made = nth(await carets([caretsOf(text, { width: 200, detail: "lines" }, points, [...ranges, [0, MAX_BYTES]])]), 0);

      expect(made.hits.length).toBe(points.length);
      expect(nth(made.selections, -1).length).toBe(made.lines.filter((each) => each.width > 0).length);
    }
  }, TIMEOUT_MS);

  test("[carets-change-nothing] asking for carets shapes nothing and leaves the layout as it was", async () => {
    for (const { name, text, style } of ALL) {
      const kept = { ...layoutOf(text, style), name: "kept" };
      const body = (at: string | undefined): string | undefined => at?.replace(/,"allocations":\[[\d,]*\]/u, "");
      const lines = await rawLab([frame, kept, stats, caretsOf(text, style, [[9, 9]], [[0, 9]]), { op: "again", name: "kept" }, stats, kept], FACES);

      expect(body(lines[4]), name).toBe(body(lines[1]));
      expect(body(lines[6]), name).toBe(body(lines[1]));
      expect(statsOf(lines[5]).misses, name).toBe(statsOf(lines[2]).misses);
      expect(lines[6], name).toContain('"allocations":[0,0]');
    }
  }, TIMEOUT_MS);
});

describe("word and cluster steps (segment.h)", () => {
  type Words = { readonly nextWord: readonly number[]; readonly wordAfter: readonly number[]; readonly wordBefore: readonly number[] };

  test("[segment-cost] word and cluster steps through a megabyte of short paragraphs read only the paragraph they are in", async () => {
    const text = "a few words in it\n".repeat(50_000);
    const [line] = await rawLab([{ op: "steps", text }]);
    // SAFETY: the tool's line for `steps` (engine/text-lab-cli/text_lab.cc).
    const made = JSON.parse(line ?? "") as { readonly words: number; readonly clusters: number; readonly allocations: readonly number[] };

    expect([made.words, made.clusters]).toEqual([2 * 5 * 50_000, 2 * text.length]);
    // The buffer of a step is as long as the paragraph. An end of a paragraph can need the next one's too.
    expect(made.allocations[0]).toBeLessThanOrEqual(2 * made.words);
  }, TIMEOUT_MS);

  test("[segment-paragraphs] words are found the same from every offset, whatever breaks the paragraphs", async () => {
    for (const mark of ["\n", "\r", "\r\n", "\v", "\u0085", "\u2028", "\u2029", "\n\r", "\r\n\r\n"]) {
      const parts = [`ab cd${mark}`, `\u00E9f \u{1F468}${mark}`, `${mark}`, "gh i"];
      const text = parts.join("");
      const lines = await rawLab([text, ...parts].map((each) => ({ op: "segment", text: each })));
      // SAFETY: the tool's lines for `segment` (engine/text-lab-cli/text_lab.cc).
      const [whole, ...alone] = lines.map((each) => JSON.parse(each) as Words);
      const starts = parts.map((_, index) => bytesOf(parts.slice(0, index).join("")));
      const size = bytesOf(text);

      // A boundary before white space is not a stop, so those of the paragraph of white space alone are left out.
      const stops = [0, ...alone.flatMap(({ nextWord }, index) => nextWord.map((at) => at + nth(starts, index)))].filter((at) => at !== nth(starts, 2));

      expect(whole?.nextWord).toEqual(stops.slice(1));

      for (let offset = 0; offset <= size; offset += 1) {
        expect(whole?.wordAfter[offset], `${JSON.stringify(mark)} after ${offset}`).toBe(stops.find((at) => at > offset) ?? size);
        expect(whole?.wordBefore[offset], `${JSON.stringify(mark)} before ${offset}`).toBe(stops.findLast((at) => at < offset) ?? 0);
      }
    }
  }, TIMEOUT_MS);
});
