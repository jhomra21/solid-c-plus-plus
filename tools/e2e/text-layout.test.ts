/**
 * End-to-end test of paragraph layout (Phase 3 M1, plans/phase-3-design.md, 4.1): the real scx-text-lab-cli lays out a list of texts and
 * prints what FontEngine::layout and FontEngine::measure gave, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 16 are the design's table, in its order. Where the design holds a row by a
 * generated tear rule, the row has a case over fixed texts here first, and the rule's name is given in words; the rule is added with its
 * planted bug in the second stage of M1.
 *
 *  1. A Latin line shapes differently from Phase 2: other glyphs, positions or atlas places than shape() gives, at any size or scale.
 *     [latin-unchanged]
 *  2. A line is wider than the wrap width although it holds more than one cluster. [lines-fit-width] (tear rule: wrap-fits)
 *  3. Text is lost or repeated at a line break: the lines' byte ranges do not cover the text once, in order. [lines-cover-text]
 *     (tear rule: wrap-covers)
 *  4. A hard break is ignored, in any of its forms, or a break at the end of the text gives no empty last line [hard-breaks], or CR LF
 *     gives two lines [crlf-is-one-break]. (tear rule: mandatory-breaks-hold)
 *  5. A word longer than the line overflows, is broken inside a cluster, or is broken although it fits on a line of its own.
 *     [long-word-breaks-at-clusters]
 *  6. Trailing white space starts a line, pushes a word down, counts toward the width, or makes a line of its own.
 *     [trailing-space-hangs]
 *  7. The visual order of a line with both directions is wrong: levels, the reset of trailing white space, or numbers.
 *     [bidi-visual-order] (tear rule: bidi-levels-match-reference)
 *  8. Arabic loses its joining forms at the edge of a run, of a shaped chunk or of a line. [arabic-joins-across-runs]
 *  9. A cluster is split between two faces, because its mark is missing from the face of its letter. [cluster-one-face]
 * 10. Breaking cached shapes at another width differs from a fresh layout in any number. [rebreak-equals-fresh]
 *     (tear rule: relayout-equals-fresh)
 * 11. The cache answers with a layout made for another width, line height, line cap, wrap, alignment, overflow, size, weight or
 *     direction, or measure() says another size than layout(). [cache-key-complete] [measure-equals-layout]
 *     (tear rules: width-monotone, measure-is-pure)
 * 12. A line with an ellipsis is wider than the box, cuts a cluster, is missing where text was left out, or is there where none was.
 *     [ellipsis-fits]
 * 13. Empty text, only spaces, only a newline, a zero width, one line with wrapping: an undefined size or a crash. [degenerate-inputs]
 * 14. Text over 1 MiB is laid out whole, or cut inside a cluster [text-cap]. A paragraph over 65,536 bytes is shaped in one call, is cut
 *     inside a cluster, or changes at the cut [paragraph-chunks].
 * 15. WebAssembly lays out differently from native. [layout-matches-wasm] (tear rule: layout-identical-across-hosts)
 * 16. An entry in use is evicted in the frame that uses it, so a layout handed out earlier in the frame points at freed memory.
 *     [cache-keeps-used], a case of tools/e2e/text-cache.test.ts
 *
 * Found while planning the code:
 *
 * 17. A cache hit copies the text, builds a key or allocates in any other way, by text or by LayoutRef, for one paragraph or several.
 *     [hit-allocates-nothing]
 * 18. A line entry dies with its shape entry, so measuring a text shapes it again; or it stays, and the lines painted from the shape
 *     made again differ. [line-entry-outlives-shape]
 * 19. The levels are bounded one by one, so together with the lines of shape() they pass the one budget; or what a frame was allowed to
 *     keep over it is never given back. [one-budget]
 * 20. A LayoutRef answers for another style or line spec, after its entry was evicted, or after reset_text(). [stale-layout-ref]
 * 21. The atlas is emptied and a line's quads still point at the old places. [quads-after-atlas-reset]
 * 22. ink_bounds() is smaller than what the glyphs cover, so culling drops ink that is on screen (marks stacked far out of the line).
 *     [ink-covers-glyphs]
 * 23. The base direction is taken from the whole text and not from each paragraph, a set direction is ignored, or start and end do not
 *     follow it. [base-direction]
 * 24. A line is aligned in the wrong box: trailing white space counts, one line per paragraph is aligned in its own width and not in
 *     that of the widest line, or a line wider than the box loses its start. [alignment]
 * 25. A fallback face changes the height of its line, or a set line height is not split above and below as paint does today.
 *     [line-height]
 * 26. A joiner, variation selector or other ignorable code point that a face has no glyph for pushes its cluster into another face.
 *     [ignorables-keep-face]
 * 27. A cluster with emoji presentation is not tried on the emoji face first, one with U+FE0E is, or a digit is taken for an emoji.
 *     [emoji-face-first]
 * 28. emoji_data.inc is not what the pinned emoji-data.txt gives. [emoji-data-current]
 * 29. Shaping or breaking reads the machine's locale. [locale-changes-nothing]
 * 30. Hostile text crashes, reads past an end, or takes time that grows with the square of its length: isolates never closed (each
 *     first-strong isolate makes SheenBidi scan to its end), embeddings nested past the limit, one combining mark 100,000 times, a script
 *     change at every letter, NUL and the other controls, U+001C to U+001E (paragraph separators to UAX #9 and not to UAX #14).
 *     [hostile-text]
 * 31. wrap none breaks a line at the width, ignores a hard break, or does not truncate with an ellipsis. [no-wrap]
 * 32. max_lines counts lines per paragraph and not for the whole text, or the last line kept at the end of a paragraph shows no sign
 *     that more text follows. [max-lines-across-paragraphs]
 * 33. An edit of one paragraph shapes the others again. [edit-shapes-one-paragraph]
 * 34. segment.h gives an offset inside a cluster, never moves on, goes past an end, or counts UTF-16 wrong for astral characters.
 *     [segment-boundaries]
 * 35. A glyph that is larger than the atlas, or that no longer fits, stops the line instead of being left out. [glyph-too-large]
 * 36. Sizes and widths at the ends of their types overflow: a huge pixel size, a negative width, a line cap of one and the largest.
 *     [extreme-numbers]
 * 37. A bad command line or request list is taken for a run. [usage]
 *
 * Found in review of the first stage:
 *
 * 38. Layouts of widths a resize has left behind push the shapes out of the cache, so every frame of the resize shapes the texts again,
 *     with one width for each text and frame or several. [resize-shapes-once]
 * 39. The same for the paragraph lines of a text of several paragraphs, or each width keeps a copy of the text.
 *     [resize-shapes-once-paragraphs]
 * 40. A layout counts as left behind because its text was not asked for in a frame (it is off the screen, or nothing changed), and goes
 *     before ones that are. [quiet-layouts-stay]
 * 41. A layout that was left behind and is asked for again is still first to go, and is dropped in the frame that uses it; or two
 *     nodes with one text at two widths drop each other's layout in turn. [left-layout-comes-back]
 * 42. A frame far over the budget drops the shape it is painting from, so each further line shapes the whole paragraph again.
 *     [painted-shape-stays]
 * 43. The bytes counted for painted lines are not the bytes they take, or counting them walks every line of the layout.
 *     [painted-bytes-counted]
 * 44. The last line under a cap ends before its hard break although nothing of it was cut, so the offsets after the break are on no
 *     line. [capped-line-keeps-break]
 * 45. The lab tool reads a layout that the engine dropped. [again-after-drop]
 * 46. A size that rounds to 0 draws glyphs one pixel large, because FreeType raises it to one pixel. [zero-size-draws-nothing]
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  bytesOf,
  clusterStarts,
  FONTS,
  layoutOf,
  layouts,
  layoutText,
  lineTexts,
  rawLab,
  runLab,
  outlinesOf,
  SIZE,
  sliceBytes,
  statsOf,
  TARGET,
  wasmIsBuilt,
} from "./text-lab.ts";

import type { Glyph, Layout, Line, Operation, Stats, Style } from "./text-lab.ts";

const TIMEOUT_MS = 120_000;
const FIXTURES = join("tools", "e2e", "fixtures", "text-layout");
const MAX_BYTES = 1_048_576;
const SANITIZED = (Bun.env["SCX_PRESET"] ?? "").includes("asan");
const WIDTHS = [0, 1, 7, 20, 33, 50, 80, 121, 200, 333, 1000];

const BOTH = [FONTS.inter, FONTS.tinos, FONTS.amiri];

/** Texts of every kind the engine has to lay out, each with its name for a message. */
const TEXTS: readonly (readonly [string, string])[] = [
  ["latin", "The quick brown fox jumps over the lazy dog, again and again."],
  ["spaces", "  lead  and   trail   "],
  ["breaks", "one\ntwo two\n\nthree\n"],
  ["long word", "a Donaudampfschifffahrtsgesellschaft b"],
  ["hyphens", "well-known state-of-the-art e-mail"],
  ["hebrew", "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD 123 \u05D0\u05D1\u05D2"],
  ["mixed", "He said \u05E9\u05DC\u05D5\u05DD (twice) and \u0633\u0644\u0627\u0645 too."],
  ["arabic", "\u0627\u0644\u0633\u0644\u0627\u0645 \u0639\u0644\u064A\u0643\u0645 \u0648\u0631\u062D\u0645\u0629"],
  ["marks", "e\u0301a\u0308 o\u0323\u0302 cafe\u0301"],
  ["cjk", "\u65E5\u672C\u8A9E\u306E\u30C6\u30AD\u30B9\u30C8\u3002\u3053\u308C"],
  ["emoji", "a \u{1F468}\u200D\u{1F469}\u200D\u{1F467} b \u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7} c"],
];

/** Runs every layout in an engine that has made nothing before it. */
const freshly = (operations: readonly Operation[]): Operation[] => operations.flatMap((operation) => [{ op: "reset" }, operation]);

async function freshLayouts(operations: readonly Operation[], fonts: readonly string[] = BOTH): Promise<Layout[]> {
  return (await layouts(freshly(operations), { fonts })).filter((_, index) => index % 2 === 1);
}

/** Everything about a layout that does not depend on what the engine drew before. */
const placed = ({ size, ink, truncated, lines }: Layout) => ({
  size,
  ink,
  truncated,
  lines: lines.map(({ glyphs, ...line }) => ({ ...line, glyphs: glyphs.map((glyph) => glyph.slice(0, 4)) })),
});

const place = (glyph: Glyph | undefined): string => String(glyph?.slice(4));

/** Reads a line's glyphs from left to right as letters, by their place in the atlas. Each letter has to have one glyph. */
async function visualText(text: string, style: Style, letters: string, fonts: readonly string[]): Promise<string[]> {
  const alone = [...letters];
  const [whole, ...singles] = await layouts([layoutOf(text, style), ...alone.map((letter) => layoutOf(letter))], { fonts });
  const names = new Map(singles.map((single, index) => [place(single.lines[0]?.glyphs[0]), alone[index] ?? ""]));

  return (whole?.lines ?? []).map((line) => [...line.glyphs].map((glyph) => names.get(place(glyph)) ?? "?").join(""));
}

const nth = <Item>(items: readonly Item[], index: number): Item => {
  const item = items.at(index);

  if (item === undefined) throw new Error(`no item ${index} of ${items.length}`);

  return item;
};

const linesOf = (layout: Layout): readonly Line[] => layout.lines;

describe("the line of one Latin text", () => {
  test("[latin-unchanged] 200 corpus lines have the quads shape() gives, at every size, scale and weight", async () => {
    // SAFETY: a checked-in array of strings.
    const corpus = JSON.parse(readFileSync(join(FIXTURES, "latin-lines.json"), "utf8")) as string[];
    const fonts = [FONTS.inter, FONTS.interSemiBold];

    expect(new Set(corpus).size).toBe(200);

    // Two processes, so neither path finds a glyph the other put in the atlas: the places have to be equal too.
    for (const scale of SANITIZED ? [1.25] : [1, 1.25, 1.5, 2]) {
      const plan = (op: string): Operation[] =>
        [11, 14, 17.5, 32].flatMap((points) => [400, 401].map((weight) => ({ points, weight }))).flatMap(({ points, weight }) => [
          { op: "frame", value: scale },
          ...corpus.map((text): Operation => ({ op, text, size_units: Math.round(points * scale * 64), weight, wrap: "none" })),
        ]);

      const before = await rawLab(plan("shape"), { fonts });
      const after = await rawLab(plan("layout"), { fonts });

      for (const [index, line] of before.entries()) {
        if (line.includes('"hits"')) continue;
        // SAFETY: the tool's shape and layout lines (engine/text-lab-cli/text_lab.cc).
        const single = JSON.parse(line) as { readonly width: number; readonly ascent: number; readonly glyphs: readonly Glyph[] };
        // SAFETY: as above.
        const laidOut = JSON.parse(nth(after, index)) as Layout;
        const only = nth(laidOut.lines, 0);

        expect(laidOut.lines.length).toBe(1);
        expect(only.glyphs).toEqual(single.glyphs);
        expect([only.width, only.baseline]).toEqual([Math.ceil(single.width), Math.round(single.ascent)]);
      }
    }
  }, TIMEOUT_MS);
});

describe("sizes and ranges", () => {
  test("[capped-line-keeps-break] the last line under a cap ends after its hard break, unless the ellipsis cut it", async () => {
    const samples: readonly (readonly [string, Style, number])[] = [
      ["a\nb", { max_lines: 1 }, 2],
      ["a\r\nb", { max_lines: 1 }, 3],
      ["a\u2028b", { max_lines: 1 }, 4],
      ["\nb", { max_lines: 1 }, 1],
      ["a\n\nb", { max_lines: 2 }, 3],
      ["a\n", { max_lines: 1 }, 2],
      ["ab cd\nef", { max_lines: 2, width: 25 }, 6],
      // The cap is inside the paragraph, so its break is not on the line.
      ["ab cd\nef", { max_lines: 1, width: 25 }, 3],
      ["a\nb", { max_lines: 1, overflow: "ellipsis" }, 1],
      ["a\nb", { max_lines: 2, overflow: "ellipsis" }, 3],
    ];

    for (const [text, style, end] of samples) {
      const layout = await layoutText(text, style);

      expect(nth(layout.lines, -1).end, `${JSON.stringify(text)} ${JSON.stringify(style)}`).toBe(end);
      // The empty line after a final break is left out too.
      expect(layout.truncated).toBe(end < bytesOf(text) || text === "a\n");
    }
  }, TIMEOUT_MS);

  test("[zero-size-draws-nothing] a size that rounds to 0 draws no glyph, also after the face was used at another size", async () => {
    const [, none] = await layouts([layoutOf("abc"), layoutOf("abc", { size_units: 0 })]);

    expect(nth(none?.lines ?? [], 0).glyphs).toEqual([]);
    expect(none?.size).toEqual([0, 0]);
  }, TIMEOUT_MS);

  test("[again-after-drop] the lab tool does not read a layout after the frame it is good for", async () => {
    const start: Operation[] = [{ op: "frame", value: 1 }, layoutOf("some text", { name: "kept" })];

    for (const drop of [{ op: "reset" }, { op: "frame", value: 2 }, { op: "frame", value: 1 }]) {
      for (const read of [{ op: "again", name: "kept" }, { op: "paint", name: "kept", value: 0 }]) {
        const outcome = await rawLab([...start, drop, read]).then(() => "read", String);

        expect(outcome, `${drop.op} ${drop.value ?? ""}, ${read.op}`).toContain("nothing is kept under that name");
      }
    }
  }, TIMEOUT_MS);
});

describe("breaking lines", () => {
  test("[lines-fit-width] no line of more than one cluster is wider than the width", async () => {
    for (const [name, text] of TEXTS) {
      const clusters = clusterStarts(text);
      const made = await layouts(WIDTHS.map((width) => layoutOf(text, { width })), { fonts: BOTH });

      for (const [index, layout] of made.entries()) {
        const width = nth(WIDTHS, index);

        for (const line of linesOf(layout)) {
          // White space at the end hangs, so it does not count.
          const end = line.start + bytesOf(sliceBytes(text, line.start, line.end).trimEnd());
          const inside = [...clusters].filter((at) => at > line.start && at < end).length;

          expect(line.width <= width || inside === 0, `${name} at ${width}: ${line.width}`).toBe(true);
        }

        expect(layout.size[0]).toBe(Math.max(...layout.lines.map((line) => line.width)));
      }
    }
  }, TIMEOUT_MS);

  test("[lines-cover-text] the lines hold every byte once, in order, and start at clusters", async () => {
    for (const [name, text] of TEXTS) {
      const clusters = clusterStarts(text);

      for (const layout of await layouts(WIDTHS.map((width) => layoutOf(text, { width })), { fonts: BOTH })) {
        let at = 0;

        for (const line of linesOf(layout)) {
          expect(line.start, name).toBe(at);
          expect(clusters.has(line.start), `${name}: ${line.start} is inside a cluster`).toBe(true);
          at = line.end;
        }

        expect(at, name).toBe(bytesOf(text));
      }
    }
  }, TIMEOUT_MS);

  test("[hard-breaks] every form of a hard break ends a line, and one at the end is followed by an empty line", async () => {
    for (const mark of ["\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]) {
      const text = `ab${mark}cd${mark}`;
      const layout = await layoutText(text);

      expect(lineTexts(text, layout), `U+${mark.charCodeAt(0).toString(16)}`).toEqual([`ab${mark}`, `cd${mark}`, ""]);
      expect(layout.size[1]).toBe(3 * nth(layout.lines, 1).top);
      // The mark itself has no glyph.
      expect(layout.lines.map((line) => line.glyphs.length)).toEqual([2, 2, 0]);
    }

    const blank = await layoutText("\n\n");

    expect(blank.lines.length).toBe(3);
  }, TIMEOUT_MS);

  test("[crlf-is-one-break] CR LF ends one line, LF CR two", async () => {
    expect(lineTexts("a\r\nb", await layoutText("a\r\nb"))).toEqual(["a\r\n", "b"]);
    expect(lineTexts("a\n\rb", await layoutText("a\n\rb"))).toEqual(["a\n", "\r", "b"]);
    expect(lineTexts("a\r\n\r\nb", await layoutText("a\r\n\r\nb"))).toEqual(["a\r\n", "\r\n", "b"]);
  }, TIMEOUT_MS);

  test("[long-word-breaks-at-clusters] a word is broken only when it is wider than a whole line, and then between clusters", async () => {
    const word = "supercalifragilistic";
    const text = `so ${word} it is`;
    const [whole, before] = await layouts([layoutOf(word), layoutOf("so ")]);
    const width = nth(whole?.lines ?? [], 0).width;

    expect(before?.size[0]).toBeGreaterThan(0);
    expect(lineTexts(text, await layoutText(text, { width }))).toEqual(["so ", `${word} `, "it is"]);
    const narrow = lineTexts(text, await layoutText(text, { width: width - 1 }));

    expect(narrow[0]).toBe("so ");
    expect(word.startsWith(nth(narrow, 1))).toBe(true);
    expect(nth(narrow, 1).length).toBeGreaterThan(10);

    // One cluster of a letter and its marks, a joined family and a flag each stay whole at width 0.
    const clusters = ["e\u0301\u0323", "x", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1E9}\u{1F1EA}"];

    expect(lineTexts(clusters.join(""), await layoutText(clusters.join(""), { width: 0 }))).toEqual(clusters);
  }, TIMEOUT_MS);

  test("[trailing-space-hangs] white space at a break stays on its line, out of its width", async () => {
    const [word, both] = await layouts([layoutOf("hello"), layoutOf("hello world", { wrap: "none" })]);
    const width = word?.size[0] ?? 0;
    const text = "hello      world   ";
    const layout = await layoutText(text, { width });

    expect(lineTexts(text, layout)[0]).toBe("hello      ");
    expect(lineTexts(text, layout).slice(1).join("")).toBe("world   ");
    expect(nth(layout.lines, 0).width).toBe(width);
    // The spaces after the last word do not push it down or make a line.
    expect(lineTexts("hello world   ", await layoutText("hello world   ", { width: both?.size[0] ?? 0 }))).toEqual(["hello world   "]);

    for (const space of ["\t", "\u1680", "\u2003", "\u205F", "\u3000"]) {
      const spaced = `hello${space}${space}world`;

      expect(lineTexts(spaced, await layoutText(spaced, { width }))[0], `U+${space.charCodeAt(0).toString(16)}`).toBe(`hello${space}${space}`);
    }

    // A no-break space is a part of the word.
    expect((await layoutText("a\u00A0", { width: 1000 })).size[0]).toBeGreaterThan((await layoutText("a ", { width: 1000 })).size[0]);
  }, TIMEOUT_MS);

  test("[no-wrap] without wrapping only a hard break ends a line, and the text past the box may end in an ellipsis", async () => {
    const text = "one two three four\nfive";
    const clip = await layoutText(text, { width: 40, wrap: "none" });

    expect(lineTexts(text, clip)).toEqual(["one two three four\n", "five"]);
    expect([clip.truncated, nth(clip.lines, 0).width > 40]).toEqual([false, true]);
    const cut = await layoutText(text, { width: 40, wrap: "none", overflow: "ellipsis" });

    expect(cut.lines.map((line) => line.truncated)).toEqual([true, false]);
    expect(nth(cut.lines, 0).width).toBeLessThanOrEqual(40);
    expect(lineTexts(text, cut)[1]).toBe("five");
    // As shape() has it: the space at the end is a part of a line that does not wrap.
    const [plain, spaced] = await layouts([layoutOf("ab", { wrap: "none" }), layoutOf("ab ", { wrap: "none" })]);

    expect(spaced?.size[0]).toBeGreaterThan(plain?.size[0] ?? Infinity);
  }, TIMEOUT_MS);
});

describe("direction", () => {
  const HEBREW = "\u05D0\u05D1\u05D2\u05D3";

  /** What UAX #9 gives, worked out by hand. "(" is at the left of a pair whatever its direction, so the glyph is the mirrored one. */
  const CASES: readonly (readonly [string, Style["direction"], string])[] = [
    ["ab \u05D0\u05D1\u05D2 cd", "auto", "ab\u05D2\u05D1\u05D0cd"],
    ["\u05D0\u05D1 cd \u05D2\u05D3", "auto", "\u05D3\u05D2cd\u05D1\u05D0"],
    ["ab \u05D0\u05D1", "rtl", "\u05D1\u05D0ab"],
    ["\u05D0\u05D1 12 \u05D2\u05D3", "auto", "\u05D3\u05D212\u05D1\u05D0"],
    ["ab \u05D0\u05D1 12", "auto", "ab12\u05D1\u05D0"],
    ["\u05D0\u05D1(cd)", "auto", "(cd)\u05D1\u05D0"],
    // An isolate takes the direction of its first letter, to its end or to the end of the paragraph.
    ["ab \u2068\u05D0\u05D1 cd\u2069 12", "ltr", "abcd\u05D1\u05D012"],
    ["ab \u2068\u05D0\u05D1 cd", "ltr", "abcd\u05D1\u05D0"],
    ["ab \u2068cd \u05D0\u05D1\u2069", "rtl", "cd\u05D1\u05D0ab"],
    ["ab \u2068\u2067\u05D0\u2069cd \u05D0\u05D1", "ltr", "ab\u05D0cd\u05D1\u05D0"],
    ["\u202Eabcd", "ltr", "dcba"],
    // U+001C ends a paragraph to UAX #9 and not to UAX #14: the line goes on, at the same direction.
    ["ab\u05D0\u05D1\u001Ccd", "ltr", "ab\u05D1\u05D0cd"],
  ];

  test("[bidi-visual-order] letters, numbers, brackets and isolates are in the order of UAX #9", async () => {
    for (const [text, direction, expected] of CASES) {
      const [line] = await visualText(text, { direction }, `abcd${HEBREW}12()`, [FONTS.tinos]);

      expect(line, JSON.stringify(text)).toBe(expected);
    }

    // Broken lines are reordered each by itself, and the space at a break goes to the end of the line.
    const text = "\u05D0\u05D1 ab cd \u05D2\u05D3";
    const width = (await layoutText("\u05D0\u05D1 ab", {}, { fonts: [FONTS.tinos] })).size[0];

    expect(await visualText(text, { width }, `abcd${HEBREW}`, [FONTS.tinos])).toEqual(["ab\u05D1\u05D0", "\u05D3\u05D2cd"]);

    for (const line of (await layoutText(text, { width }, { fonts: [FONTS.tinos] })).lines) {
      expect(nth(line.glyphs, 0)[0]).toBeGreaterThanOrEqual(-1);
    }
  }, TIMEOUT_MS);

  test("[base-direction] each paragraph has the direction of its own first letter, unless one is set", async () => {
    const text = `12 ${HEBREW}\nabc\n...\n${HEBREW} ab`;
    const fonts = [FONTS.tinos];

    expect((await layoutText(text, {}, { fonts })).lines.map((line) => line.rtl)).toEqual([true, false, false, true]);

    for (const direction of ["ltr", "rtl"] as const) {
      expect((await layoutText(text, { direction }, { fonts })).lines.map((line) => line.rtl)).toEqual(Array.from({ length: 4 }, () => direction === "rtl"));
    }

    const sides = async (align: Style["align"]): Promise<boolean[]> =>
      (await layoutText(text, { align, width: 400 }, { fonts })).lines.map((line) => line.x === 400 - line.width);

    expect(await sides("start")).toEqual([true, false, false, true]);
    expect(await sides("end")).toEqual([false, true, true, false]);
  }, TIMEOUT_MS);

  test("[alignment] lines are aligned in the box or in the widest line, without their trailing space", async () => {
    const text = "one two  \nthree four five\nsix";

    const at = (align: Style["align"], free: number): number => {
      if (align === "center") return Math.floor(free / 2);

      return align === "right" || align === "end" ? free : 0;
    };

    for (const align of ["left", "start", "right", "end", "center"] as const) {
      const [boxed, free] = await layouts([layoutOf(text, { align, width: 300 }), layoutOf(text, { align })]);

      for (const [layout, width] of [[boxed, 300], [free, free?.size[0] ?? 0]] as const) {
        for (const line of layout?.lines ?? []) expect(line.x, align).toBe(at(align, width - line.width));
      }

      // Too wide for the box: the start of the line stays in it.
      expect(nth((await layoutText(text, { align, width: 20, wrap: "none" })).lines, 1).x).toBe(0);
    }

    const hebrew = nth((await layoutText(`${HEBREW}${HEBREW}`, { align: "center", width: 20, wrap: "none" }, { fonts: [FONTS.tinos] })).lines, 0);

    expect(hebrew.x).toBe(20 - hebrew.width);
  }, TIMEOUT_MS);
});

describe("faces and shaping", () => {
  const AMIRI = { fonts: [FONTS.amiri] };
  /** In this font its first, middle, last and lone forms have four sizes, and the middle one is always the same glyph. */
  const HEH = "\u0647";

  test("[arabic-joins-across-runs] letters keep their joined forms at the edges of runs, chunks and lines", async () => {
    // Longer than one shaping call, and one word, so both the chunks and the lines cut it between joined letters.
    const count = SANITIZED ? 40_000 : 80_000;
    const three = await layoutText(HEH.repeat(3), {}, AMIRI);
    const medial = nth(nth(three.lines, 0).glyphs, 1);
    const long = await layoutText(HEH.repeat(count), { width: 500 }, AMIRI);
    const glyphs = long.lines.flatMap((line) => line.glyphs);
    const body = medial.slice(2, 4).join();

    expect(long.lines.length).toBeGreaterThan(100);
    expect(new Set(nth(three.lines, 0).glyphs.map((glyph) => glyph.slice(2, 4).join())).size).toBe(3);
    // All but the two at the ends of the word.
    expect([glyphs.length, glyphs.filter((glyph) => glyph.slice(2, 4).join() === body).length]).toEqual([count, count - 2]);

    // U+202D gives the second letter another level, so the two are shaped apart. Each still sees the other.
    const [pair, split, lone] = await layouts([layoutOf(HEH.repeat(2)), layoutOf(`${HEH}\u202D${HEH}`), layoutOf(HEH)], AMIRI);
    const widths = (layout: Layout | undefined): string[] => (layout?.lines[0]?.glyphs ?? []).map((glyph) => glyph.slice(2, 4).join()).sort();

    expect(split?.lines[0]?.runs).toBeGreaterThan(1);
    expect(widths(split)).toEqual(widths(pair));
    expect(widths(split)).not.toEqual([...widths(lone), ...widths(lone)].sort());
  }, TIMEOUT_MS);

  test("[cluster-one-face] a letter whose mark is missing from its face goes with the mark to the next face", async () => {
    const text = "x\u0325";
    const [alone] = outlinesOf(await layoutText(text, {}, { fonts: [FONTS.notoBold] }));
    const chain = { fonts: [FONTS.inter, FONTS.notoBold] };

    expect(outlinesOf(await layoutText(text, {}, chain))[0]).toEqual(alone);
    expect(outlinesOf(await layoutText("x", {}, chain))).toEqual(outlinesOf(await layoutText("x")));
    // The letters next to it keep the first face.
    const mixed = nth(outlinesOf(await layoutText(`x${text}x`, {}, chain)), 0);

    expect(mixed[0]).toEqual(nth(nth(outlinesOf(await layoutText("x")), 0), 0));
    expect(mixed[1]?.slice(2)).toEqual(alone?.[0]?.slice(2));
    // No face has it: the first one draws its box for it.
    expect(outlinesOf(await layoutText("\u65E5\u0325", {}, chain))).toEqual(outlinesOf(await layoutText("\u65E5\u0325")));
  }, TIMEOUT_MS);

  test("[ignorables-keep-face] a joiner or selector without a glyph does not change the face of its cluster", async () => {
    const chain = { fonts: [FONTS.inter, FONTS.blank] };

    for (const mark of ["\u200D", "\u200C", "\uFE0E", "\u00AD", "\u2060", "\u{E0100}", "\u034F"]) {
      const text = `a${mark}b`;
      const made = await layoutText(text, {}, chain);

      expect(outlinesOf(made), `U+${mark.codePointAt(0)?.toString(16)}`).toEqual(outlinesOf(await layoutText(text)));
      expect(nth(made.lines, 0).runs).toBe(1);
    }
  }, TIMEOUT_MS);

  test("[emoji-face-first] emoji presentation picks the color face first, text presentation never does", async () => {
    const waving = "\u{1F3F4}";
    // The blank face is before the color one and has every character, with no width.
    const chain = { fonts: [FONTS.inter, FONTS.blank, FONTS.emoji] };
    const [emoji, text] = await layouts([layoutOf(waving), layoutOf(`${waving}\uFE0E`)], chain);

    expect(emoji?.size[0]).toBeGreaterThan(10);
    expect(text?.size[0]).toBe(0);
    const digits = { fonts: [FONTS.inter, FONTS.emojiDigits] };
    const [plain, asText, asEmoji] = await layouts([layoutOf("2"), layoutOf("2\uFE0E"), layoutOf("2\uFE0F")], digits);
    const inter = (await layoutText("2")).size[0];

    expect([plain?.size[0], asText?.size[0]]).toEqual([inter, inter]);
    expect(asEmoji?.size[0]).not.toBe(inter);
  }, TIMEOUT_MS);

  test.skipIf(SANITIZED)("[emoji-data-current] emoji_data.inc is what the pinned emoji-data.txt gives", async () => {
    const check = Bun.spawn(["bun", "tools/unicode/gen-emoji.ts", "--check"], { stdout: "pipe", stderr: "pipe" });
    const [said, code] = await Promise.all([check.stdout.text(), check.exited]);

    expect({ said: said.trim(), code }).toEqual({ said: "engine/text/src/emoji_data.inc is up to date", code: 0 });
  }, TIMEOUT_MS);

  test("[line-height] the first face sets the height of every line, and a set height is split around it", async () => {
    const chain = { fonts: [FONTS.inter, FONTS.amiri] };
    const latin = await layoutText("ab", {}, chain);
    const arabic = await layoutText("ab \u0628\u0651", {}, chain);

    expect([arabic.size[1], nth(arabic.lines, 0).baseline]).toEqual([latin.size[1], nth(latin.lines, 0).baseline]);
    const single = nth(await rawLab([{ op: "shape", text: "ab", size_units: SIZE, weight: 400 }]), 0);
    // SAFETY: the tool's shape line (engine/text-lab-cli/text_lab.cc).
    const { ascent, descent } = JSON.parse(single) as { readonly ascent: number; readonly descent: number };

    expect([latin.size[1], nth(latin.lines, 0).baseline]).toEqual([Math.round(ascent + descent), Math.round(ascent)]);

    for (const height of [40, 10]) {
      const layout = await layoutText("ab\ncd", { line_height: height }, chain);
      // What text_origin in engine/tree/src/paint.cc computes for a node at 0 and at one line down.
      const baseline = Math.round((height - (ascent + descent)) / 2 + ascent);

      expect(layout.lines.map((line) => [line.top, line.baseline])).toEqual([[0, baseline], [height, height + baseline]]);
      expect(layout.size[1]).toBe(2 * height);
    }
  }, TIMEOUT_MS);

  test("[ink-covers-glyphs] every glyph is inside ink_bounds, stacked marks included", async () => {
    const stacks = ["Z\u0351\u036B\u0343\u036A\u0302\u0301\u0300\u030A\u0303\u0323\u0325".repeat(4), `e${"\u0301".repeat(60)}`, "fjord QJ,;", "\u0639\u0651\u064E \u064A"];
    const texts = [...stacks, ...TEXTS.map(([, text]) => text)];
    const fonts = [FONTS.inter, FONTS.notoBold, FONTS.amiri, FONTS.tinos];

    for (const size_units of [700, SIZE, 3333]) {
      const made = await layouts(texts.flatMap((text) => [layoutOf(text, { size_units, width: 150, align: "center" }), layoutOf(text, { size_units, direction: "rtl" })]), { fonts });

      for (const { ink, lines } of made) {
        for (const line of lines) {
          for (const [x, y, width, height] of line.glyphs) {
            expect(line.x + x).toBeGreaterThanOrEqual(ink[0]);
            expect(line.baseline + y).toBeGreaterThanOrEqual(ink[1]);
            expect(line.x + x + width).toBeLessThanOrEqual(ink[0] + ink[2]);
            expect(line.baseline + y + height).toBeLessThanOrEqual(ink[1] + ink[3]);
          }
        }
      }
    }
  }, TIMEOUT_MS);

  test("[locale-changes-nothing] a machine in another locale lays out the same", async () => {
    const operations = TEXTS.map(([, text]) => layoutOf(text, { width: 120 }));
    const locale = process.platform === "win32" && TARGET === "native" ? "tr-TR" : "";

    expect(await rawLab(operations, { fonts: BOTH, args: ["--locale", locale] })).toEqual(await rawLab(operations, { fonts: BOTH }));
  }, TIMEOUT_MS);
});

/** Checks that each text, cut in the same way, has its ellipsis first (0) or last (-1) on the line, and more than some bytes before it. */
async function expectSignAt(style: Style, cases: readonly (readonly [string, number, number])[]): Promise<void> {
  for (const [text, at, shown] of cases) {
    // One process, so the sign has one place in the atlas.
    const pair = await layouts([layoutOf(text, { ...style, overflow: "ellipsis" }), layoutOf("\u2026")], { fonts: [FONTS.tinos] });
    const [cut, mark] = pair.map((layout) => nth(layout.lines, 0));

    expect(place(cut?.glyphs.at(at))).toBe(place(mark?.glyphs.at(0)));
    expect(cut?.end).toBeGreaterThan(shown);
    expect(cut?.width).toBeLessThanOrEqual(style.width ?? 0);
  }
}

describe("leaving text out", () => {
  test("[ellipsis-fits] a cut line with its ellipsis fits the box, ends at a cluster, and is there only when text is left out", async () => {
    const samples: readonly (readonly [string, string, readonly string[]])[] = [
      ["latin", "cafe\u0301 office waffles and more", [FONTS.inter]],
      ["hebrew", "\u05D0\u05D1\u05D2 abc \u05D3\u05D4\u05D5 def", [FONTS.tinos]],
      ["three stops", "some words without the sign", [FONTS.molengo]],
    ];

    for (const [name, text, fonts] of samples) {
      const clusters = clusterStarts(text);
      const whole = (await layoutText(text, {}, { fonts })).size[0];
      const widths = Array.from({ length: 30 }, (_, index) => Math.round((whole * (index + 1)) / 28));

      for (const spec of [{ wrap: "none" }, { max_lines: 1 }] as const) {
        const made = await layouts(widths.map((width) => layoutOf(text, { ...spec, width, overflow: "ellipsis" })), { fonts });

        for (const [index, layout] of made.entries()) {
          const width = nth(widths, index);
          const line = nth(layout.lines, 0);

          expect(layout.lines.length).toBe(1);
          expect([layout.truncated, line.truncated], `${name} at ${width} of ${whole}`).toEqual([width < whole, width < whole]);
          expect(clusters.has(line.end), `${name}: ${line.end} is inside a cluster`).toBe(true);

          // With nothing but the ellipsis left the line may be wider than the box.
          if (line.end > 0) expect(line.width).toBeLessThanOrEqual(width);

          if (!layout.truncated) expect(line.end).toBe(bytesOf(text));
          // The space before the cut is not shown before the ellipsis.
          expect(sliceBytes(text, 0, line.end).endsWith(" ")).toBe(false);
        }
      }
    }

    // At the end of the text: on the right of a left-to-right line, on the left of a right-to-left one.
    await expectSignAt({ width: 50, max_lines: 1 }, [["abcdefgh", -1, 0], ["\u05D0\u05D1\u05D2\u05D3\u05D4\u05D5\u05D6\u05D7", 0, 0]]);
    // By the paragraph's direction alone, as CSS text-overflow has it: an override left open before the cut does not move the sign.
    // Some of the text after the override is shown.
    await expectSignAt({ width: 60, wrap: "none" }, [["ab \u202Ecdefghijkl", -1, 6], ["\u05D0\u05D1 \u202Dabcdefghijkl", 0, 8]]);

    const stops = nth((await layoutText("some words", { width: 50, wrap: "none", overflow: "ellipsis" }, { fonts: [FONTS.molengo] })).lines, 0).glyphs.slice(-3);

    expect(new Set(stops.map(place)).size).toBe(1);
  }, TIMEOUT_MS);

  test("[max-lines-across-paragraphs] the cap counts the lines of the whole text, and the last one shows that text follows", async () => {
    const text = "one two three\nfour\nfive";
    const width = (await layoutText("one two")).size[0];
    const all = lineTexts(text, await layoutText(text, { width }));

    expect(all).toEqual(["one two ", "three\n", "four\n", "five"]);

    for (const max_lines of [1, 2, 3, 4, 5]) {
      const [clip, cut] = await layouts([layoutOf(text, { width, max_lines }), layoutOf(text, { width, max_lines, overflow: "ellipsis" })]);
      const less = max_lines < all.length;

      expect(lineTexts(text, nth([clip ?? cut], 0) ?? nth([], 0)).length).toBe(Math.min(max_lines, 4));
      expect([clip?.truncated, cut?.truncated]).toEqual([less, less]);
      expect(cut?.lines.map((line) => line.truncated)).toEqual(Array.from({ length: Math.min(max_lines, 4) }, (_, index) => less && index === max_lines - 1));
    }

    // "three" ends its paragraph whole, and still gets the ellipsis, for "four" is not shown.
    const second = await layoutText(text, { width, max_lines: 2, overflow: "ellipsis" });

    expect(nth(second.lines, 1).glyphs.length).toBe("three".length + 1);
  }, TIMEOUT_MS);

  test("[degenerate-inputs] empty text, spaces, a lone break and a zero width have a defined size", async () => {
    const height = (await layoutText("x")).size[1];


    const count = async (text: string, style: Style = {}): Promise<readonly number[]> => {
      const { size, lines } = await layoutText(text, style);

      return [size[0], size[1] / height, lines.length];
    };

    expect(await count("")).toEqual([0, 1, 1]);
    expect(await count("", { width: 0, max_lines: 1, overflow: "ellipsis" })).toEqual([0, 1, 1]);
    expect(await count("    ")).toEqual([0, 1, 1]);
    expect(await count("    ", { width: 0 })).toEqual([0, 1, 1]);
    expect(await count("\n")).toEqual([0, 2, 2]);
    expect(await count(" \n \n")).toEqual([0, 3, 3]);
    expect((await count("ab c", { width: 0 })).slice(1)).toEqual([3, 3]);
    expect((await count("ab cd", { width: 30, max_lines: 1 })).slice(1)).toEqual([1, 1]);
    // Nothing fits, so only the ellipsis is left.
    expect(nth((await layoutText("abc", { width: 0, wrap: "none", overflow: "ellipsis" })).lines, 0).glyphs.length).toBe(1);
  }, TIMEOUT_MS);
});

describe("limits", () => {
  test("[text-cap] text past 1,048,576 bytes is left out, between clusters", async () => {
    const words = "lorem ipsum ";
    const exact = words.repeat(MAX_BYTES / 4).slice(0, MAX_BYTES);
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const joined = `${exact.slice(0, MAX_BYTES - 7)}${family}${family}`;
    const made = await layouts([exact, `${exact}x`, joined].map((text) => layoutOf(text, { width: 5000, detail: "lines" })));
    const [whole, over, split] = made.map(({ truncated, lines }) => ({ truncated, end: nth(lines, -1).end }));

    expect(whole).toEqual({ truncated: false, end: MAX_BYTES });
    expect(over?.truncated).toBe(true);
    expect(over?.end).toBeLessThanOrEqual(MAX_BYTES);
    expect(over?.end).toBeGreaterThan(MAX_BYTES - 8);
    // The family starts seven bytes before the limit: it is not cut in half.
    expect(split).toEqual({ truncated: true, end: MAX_BYTES - 7 });
  }, TIMEOUT_MS);

  test("[paragraph-chunks] a paragraph of several shaping calls has the lines of a short one, and no cut inside a cluster", async () => {
    // A word longer than a chunk: each letter is as wide as in a word of ten.
    const count = 200_000;
    const [ten, long] = await layouts([layoutOf("n".repeat(10)), layoutOf("n".repeat(count), { detail: "lines" })]);
    const step = nth(ten?.lines ?? [], 0).glyphs.map((glyph) => glyph[0]);

    expect(Math.abs((long?.size[0] ?? 0) / count - (ten?.size[0] ?? 0) / 10)).toBeLessThan(0.2);
    expect(step.length).toBe(10);

    // The same words again and again: lines that start at the same word have the same glyphs, before a cut and after it.
    const words = "lorem ipsum dolor sit amet ";
    const text = words.repeat(5000);
    const seen = new Map<number, string>();

    for (const line of (await layoutText(text, { width: 210 })).lines.slice(0, -1)) {
      const phase = line.start % words.length;
      const made = JSON.stringify([line.end - line.start, line.glyphs]);

      expect(made).toBe(seen.get(phase) ?? made);
      seen.set(phase, made);
    }

    // Two-letter clusters, cut by the limit at an odd place: a cluster that was cut would have another width.
    const marks = `a${"e\u0301".repeat(30_000)}`;
    const broken = await layoutText(marks, { width: 0, detail: "lines" });

    expect(broken.lines.length).toBe(30_001);
    expect(new Set(broken.lines.slice(1).map((line) => `${line.end - line.start}:${line.width}`)).size).toBe(1);
  }, TIMEOUT_MS);

  test("[hostile-text] hostile text gives a layout of all of it, in time that grows with its length", async () => {
    // Each would take minutes or hours with a step that looks at the rest of the text for every character.
    const share = SANITIZED ? 8 : 1;
    const times = (text: string): string => text.repeat(Math.floor(MAX_BYTES / bytesOf(text) / share));

    const texts: readonly (readonly [string, string])[] = [
      ["isolates never closed", times("\u2068")],
      ["isolates around letters", times("\u2068a\u2067\u05D0")],
      ["embeddings past the limit", times("\u202Ba\u202A\u05D0")],
      ["closing what was not opened", times("\u2069\u202C")],
      ["brackets", `\u05D0${times("([{").slice(2)}`],
      ["one cluster of marks", `e${"\u0301".repeat(100_000 / share)}`],
      ["marks with no letter", times("\u0301\u0325")],
      ["a script change at every letter", times("a\u0431")],
      ["a level change at every letter", times("a\u05D0")],
      ["controls", times("\u0000\u0001\u001C\u001D\u001E\u001F\u007F")],
      ["separators", times("a\u2028\u2029")],
      ["empty lines", times("\n")],
      ["short paragraphs", Array.from({ length: 100_000 / share }, (_, index) => index.toString(36)).join("\n")],
      ["flags", times("\u{1F1E9}")],
      ["joined emoji", times("\u{1F468}\u200D")],
      ["spaces", times(" ")],
      ["quotes and digits", times("\u00AB1,")],
    ];

    for (const [name, text] of texts) {
      const made = await layouts([layoutOf(text, { width: 300, detail: "lines" }), layoutOf(text, { width: 40, direction: "rtl", detail: "size" })], { fonts: BOTH });

      expect(made[0]?.lines.at(-1)?.end, name).toBe(bytesOf(text));
      expect(made[0]?.truncated, name).toBe(false);
      expect(made[1]?.lineCount, name).toBeGreaterThan(0);
    }
  }, 10 * TIMEOUT_MS);

  test("[glyph-too-large] a glyph that cannot be in the atlas is left out, and the rest of the line stays", async () => {
    // At this size "." fits an atlas of 64 pixels and "W" does not.
    const style = { size_units: 90 * 64, name: "a" };
    const results = await rawLab([{ op: "frame", value: 1 }, layoutOf("W.W", style), { op: "stats" }], { args: ["--atlas-side", "64"] });
    // SAFETY: the second line is a layout (engine/text-lab-cli/text_lab.cc).
    const layout = JSON.parse(nth(results, 1)) as Layout;

    expect(nth(layout.lines, 0).glyphs.length).toBe(1);
    expect(layout.size[0]).toBe((await layoutText("W.W", style)).size[0]);
    // It would not fit an empty atlas either, so the atlas is not emptied for it.
    expect(statsOf(results[2]).atlasResets).toBe(0);

    // More than the atlas holds: after the retry what fits is drawn, and the layout is whole.
    const text = "abcdefghijklmnopqrstuvwxyz";
    const many = await rawLab([{ op: "frame", value: 1 }, { op: "retry" }, layoutOf(text)], { args: ["--atlas-side", "40"] });
    // SAFETY: as above.
    const some = JSON.parse(nth(many, 2)) as Layout;

    expect(nth(some.lines, 0).glyphs.length).toBeGreaterThan(0);
    expect(nth(some.lines, 0).glyphs.length).toBeLessThan(text.length);
    expect(some.size).toEqual((await layoutText(text)).size);
  }, TIMEOUT_MS);

  test("[extreme-numbers] sizes, widths and heights at the ends of their types give a layout inside them", async () => {
    const MAX = 2_147_483_647;
    const text = "ab \u05D0\u05D1 cd\nef";

    const numbers = [-MAX - 1, -1, 0, 1, MAX - 1, MAX];

    const operations = numbers.flatMap((number) => [
      ...(["center", "end"] as const).flatMap((align) => (["clip", "ellipsis"] as const).map((overflow) => layoutOf(text, { width: number, align, overflow, max_lines: 1 }))),
      layoutOf(text, { line_height: number }),
      layoutOf(text, { size_units: number, width: 100 }),
      layoutOf(text, { size_units: number, width: number, line_height: MAX, max_lines: 4_294_967_295 }),
      layoutOf(text, { weight: number }),
    ]);

    for (const { size, lines } of await layouts(operations, { fonts: BOTH })) {
      expect(size[0]).toBeLessThanOrEqual(MAX);
      expect(size[1]).toBeLessThanOrEqual(MAX);

      for (const line of lines) expect(line.width).toBeGreaterThanOrEqual(0);
    }

    // The largest size counts as 16,384 pixels, a negative width as 0 and a negative size as 0.
    const [huge, limit, none] = await layouts([layoutOf("a", { size_units: MAX, detail: "lines" }), layoutOf("a", { size_units: 16_384 * 64, detail: "lines" }), layoutOf("a", { size_units: -5 })]);

    expect(huge?.size).toEqual(limit?.size ?? [0, 0]);
    expect([none?.size, none?.lines[0]?.glyphs.length]).toEqual([[0, 0], 0]);
  }, TIMEOUT_MS);
});

describe("the cache", () => {
  const specs: readonly Style[] = [
    {},
    ...WIDTHS.map((width) => ({ width })),
    { width: 80, line_height: 30 },
    { width: 80, max_lines: 2 },
    { width: 80, max_lines: 2, overflow: "ellipsis" },
    { width: 80, max_lines: 1 },
    { width: 80, wrap: "none" },
    { width: 80, wrap: "none", overflow: "ellipsis" },
    { width: 80, align: "right" },
    { width: 80, align: "center" },
    { width: 80, direction: "rtl" },
    { width: 80, direction: "ltr" },
    { width: 80, size_units: 1025 },
    { width: 80, size_units: 1500 },
    { width: 80, weight: 401 },
  ];

  test("[rebreak-equals-fresh] breaking a cached shape again is a fresh layout, and shapes nothing", async () => {
    for (const [name, text] of TEXTS) {
      const operations = WIDTHS.map((width) => layoutOf(text, { width }));
      const again = await rawLab([layoutOf(text), { op: "stats" }, ...operations, ...operations.toReversed(), { op: "stats" }], { fonts: BOTH });
      const fresh = (await freshLayouts(operations)).map(placed);
      // SAFETY: the lines between the two stats are layouts (engine/text-lab-cli/text_lab.cc).
      const made = again.slice(2, -1).map((line) => placed(JSON.parse(line) as Layout));

      expect(made.slice(0, WIDTHS.length), name).toEqual(fresh);
      expect(made.slice(WIDTHS.length).toReversed(), name).toEqual(fresh);
      expect(statsOf(again.at(-1)).misses, name).toBe(statsOf(again[1]).misses);
    }
  }, TIMEOUT_MS);

  test("[cache-key-complete] no two styles or line specs share an answer", async () => {
    for (const [name, text] of TEXTS) {
      const operations = specs.map((style) => layoutOf(text, style));
      const fresh = (await freshLayouts(operations)).map(placed);
      const shared = await layouts([...operations, ...operations.toReversed()], { fonts: BOTH });

      expect(shared.slice(0, specs.length).map(placed), name).toEqual(fresh);
      expect(shared.slice(specs.length).toReversed().map(placed), name).toEqual(fresh);
    }
  }, TIMEOUT_MS);

  test("[measure-equals-layout] measure() gives the size of layout(), before it and after it", async () => {
    for (const [name, text] of TEXTS) {
      const results = await layouts(
        specs.flatMap((style) => [{ op: "reset" }, { ...layoutOf(text, style), op: "measure" }, layoutOf(text, style), { ...layoutOf(text, style), op: "measure" }]),
        { fonts: BOTH },
      );

      for (let at = 0; at < results.length; at += 4) {
        const sizes = [1, 2, 3].map((offset) => results[at + offset]?.size);

        expect(sizes[0], name).toEqual(sizes[1]);
        expect(sizes[2], name).toEqual(sizes[1]);
      }
    }
  }, TIMEOUT_MS);

  test("[hit-allocates-nothing] a cached layout, its size and its glyphs cost no allocation", async () => {
    for (const text of ["Save", TEXTS[6]?.[1] ?? "", "one\ntwo two\nthree", "a fairly long label ".repeat(200)]) {

      for (const name of ["", "kept"]) {
        const style = { width: 80, name };

        const [first, second, third] = await layouts(
          [layoutOf(text, style), layoutOf(text, style), { ...layoutOf(text, style), op: "measure" }].flatMap((operation, index) => (index === 1 ? [{ ...operation }] : [operation])),
          { fonts: BOTH },
        );

        expect(first?.allocations[0]).toBeGreaterThan(0);
        expect(second?.allocations).toEqual([0, 0]);
        expect(third?.allocations).toEqual([0]);
      }
    }
  }, TIMEOUT_MS);

  test("[line-entry-outlives-shape] a text is measured after its shape is gone, and painted the same when it is made again", async () => {
    for (const [name, text] of TEXTS) {
      const operation = layoutOf(text, { width: 80 });
      const first = await rawLab([{ op: "frame", value: 1 }, operation, { op: "stats" }], { fonts: BOTH });
      const held = statsOf(first[2]).bytes;
      let results: string[] = [];

      // Less and less room, until the quads and a shape they need are gone. The layout has to stay all the way.
      for (let budget = held; statsOf(results[7] ?? first[2]).misses === statsOf(first[2]).misses; budget -= 64) {
        results = await rawLab(
          [{ op: "frame", value: 1 }, operation, { op: "frame", value: 1 }, { op: "budget", value: budget }, { ...operation, op: "measure" }, { op: "stats" }, operation, { op: "stats" }],
          { fonts: BOTH },
        );

        expect(statsOf(results[5]).misses, name).toBe(statsOf(first[2]).misses);
      }

      // SAFETY: these two lines are layouts (engine/text-lab-cli/text_lab.cc).
      const [before, after] = [JSON.parse(nth(results, 1)) as Layout, JSON.parse(nth(results, 6)) as Layout];

      expect({ ...after, allocations: [] }, name).toEqual({ ...before, allocations: [] });
    }
  }, TIMEOUT_MS);

  test("[one-budget] shaped lines and layouts share one budget, which only the frame in progress passes", async () => {
    const budget = 200_000;
    const texts = Array.from({ length: 400 }, (_, index) => `label number ${index}`);
    const singles = texts.map((text): Operation => ({ op: "shape", text, size_units: SIZE, weight: 400 }));
    const laidOut = texts.map((text) => layoutOf(text));
    const few = singles.slice(0, 50);
    const frame: Operation = { op: "frame", value: 1 };
    const results = await rawLab([{ op: "budget", value: budget }, frame, ...singles, { op: "stats" }, ...laidOut, { op: "stats" }, frame, ...few, { op: "stats" }, ...few, { op: "stats" }, ...singles, { op: "stats" }, ...laidOut, frame]);
    const stats = results.filter((line) => line.startsWith('{"hits"')).map(statsOf);
    const [filled, during, next, once, twice, mixed] = [2, 3, 4, 5, 6, 7].map((index) => nth(stats, index));
    const misses = (entry: Stats | undefined): number => entry?.misses ?? Number.NaN;

    expect(stats.every((entry) => entry.budgetBytes === budget)).toBe(true);
    expect(filled?.bytes).toBeLessThanOrEqual(budget);
    // Every layout of a frame stays in it, even past the budget.
    expect(during?.bytes).toBeGreaterThan(budget);

    for (const entry of stats.slice(4)) expect(entry.bytes).toBeLessThanOrEqual(budget);
    // The layouts had it all, and a few lines beside them still stay: the second time none is shaped.
    expect(once?.misses).toBe(misses(next) + few.length);
    expect(twice?.misses).toBe(misses(once));
    expect(mixed?.evictions).toBeGreaterThan(next?.evictions ?? Infinity);
  }, TIMEOUT_MS);

  test("[stale-layout-ref] a ref kept over a change of text, style, lines or after a reset gives the layout asked for", async () => {
    const name = "node";
    const steps = [layoutOf("first", { name }), layoutOf("other", { name }), ...specs.map((style) => layoutOf("first and second", { ...style, name }))];
    const made = (await layouts([...steps.slice(0, 2), { op: "reset" }, ...steps.slice(2)], { fonts: BOTH })).filter((_, index) => index !== 2);

    expect(made.map(placed)).toEqual((await freshLayouts(steps.map((step) => ({ ...step, name: "" })))).map(placed));
  }, TIMEOUT_MS);

  test("[quads-after-atlas-reset] lines kept over a reset of the atlas get the new places of their glyphs", async () => {
    const texts = ["abcdefghij", "klmnopqrst", "uvwxyzABCD"];
    const frame: Operation = { op: "frame", value: 1 };
    const all = texts.map((text, index) => layoutOf(text, { name: `n${index}` }));
    // The atlas holds one of the texts and not two, so each empties it and the lines drawn before point at pixels that are gone.
    const args = ["--atlas-side", "46"];
    const results = await rawLab([frame, ...all, { op: "stats" }, frame, ...all.toReversed(), { op: "stats" }], { args });

    expect(statsOf(results[4]).atlasResets).toBeGreaterThan(0);
    expect(statsOf(results[4]).atlasResetSinceFrame).toBe(true);

    for (const [index, operation] of all.toReversed().entries()) {
      // SAFETY: the lines after the second frame are layouts (engine/text-lab-cli/text_lab.cc).
      const again = JSON.parse(nth(results, 6 + index)) as Layout;
      const places = nth(again.lines, 0).glyphs.map(place);

      expect(placed(again)).toEqual(placed(await layoutText(operation.text ?? "")));
      // Ten letters that differ are at ten places: a stale place would be another letter's by now.
      expect(new Set(places).size).toBe(10);
    }

    // The text drawn last is the one whose places can be checked against an engine that drew nothing else.
    const alone = await layoutText(texts[0] ?? "", {}, { args });
    // SAFETY: as above.
    const last = JSON.parse(nth(results, 8)) as Layout;

    expect(nth(last.lines, 0).glyphs).toEqual(nth(alone.lines, 0).glyphs);
  }, TIMEOUT_MS);

  test("[edit-shapes-one-paragraph] after an edit only the changed paragraph is shaped", async () => {
    const paragraphs = Array.from({ length: 50 }, (_, index) => `Paragraph ${index} with a few words in it.`);
    const edited = paragraphs.map((text, index) => (index === 20 ? `${text}!` : text));
    const results = await rawLab([layoutOf(paragraphs.join("\n"), { width: 120 }), { op: "stats" }, layoutOf(edited.join("\n"), { width: 120 }), { op: "stats" }]);

    expect(statsOf(results[1]).misses).toBe(50);
    expect(statsOf(results[3]).misses).toBe(51);
    // SAFETY: the third line is a layout (engine/text-lab-cli/text_lab.cc).
    const made = JSON.parse(nth(results, 2)) as Layout;

    expect(placed(made)).toEqual(placed(await layoutText(edited.join("\n"), { width: 120 })));
  }, TIMEOUT_MS);
});

describe("the cache while a window is resized", () => {
  const frame: Operation = { op: "frame", value: 1 };
  const stats: Operation = { op: "stats" };
  const label = (index: number): string => `Label ${index}: a sentence of about sixty characters that wraps.`;

  /** The counters that each `stats` of a list printed. */
  async function counters(operations: readonly Operation[]): Promise<Stats[]> {
    const lines = await rawLab(operations);

    return lines.filter((_, index) => operations[index]?.op === "stats").map(statsOf);
  }

  const allocationsOf = (line: string): readonly number[] => {
    // SAFETY: it is called with the lines of layouts only (engine/text-lab-cli/text_lab.cc).
    const layout = JSON.parse(line) as Layout;

    return layout.allocations;
  };

  /** Every text at a width no frame had before; with `twice`, measured at another one first, as Yoga does. */
  const resize = (texts: readonly string[], frames: number, twice: boolean): Operation[] =>
    Array.from({ length: frames }, (_, index) => [
      frame,
      ...texts.flatMap((text) => [
        ...(twice ? [{ ...layoutOf(text, { width: 2000 + index }), op: "measure" }] : []),
        layoutOf(text, { width: 100 + index }),
      ]),
      stats,
    ]).flat();

  test("[resize-shapes-once] a resize shapes every text in its first frame and never again", async () => {
    for (const [count, frames] of SANITIZED ? [[200, 90]] as const : [[50, 400], [200, 120], [1000, 20]] as const) {
      const texts = Array.from({ length: count }, (_, index) => label(index));

      for (const twice of [false, true]) {
        const seen = await counters(resize(texts, frames, twice));
        const name = `${count} texts, ${twice ? "two widths" : "one width"}`;

        expect(seen.map((entry) => entry.misses), name).toEqual(seen.map(() => count));
        // Without an eviction the budget was never reached, and the case shows nothing.
        expect(seen.at(-1)?.evictions, name).toBeGreaterThan(0);
        expect(Math.max(...seen.map((entry) => entry.bytes)), name).toBeLessThanOrEqual(nth(seen, 0).budgetBytes);
      }
    }
  }, 4 * TIMEOUT_MS);

  test("[resize-shapes-once-paragraphs] a resize of texts with several paragraphs shapes each once and keeps one copy of the text", async () => {
    const texts = Array.from({ length: 50 }, (_, index) => [0, 1, 2, 3].map((part) => label((index * 4) + part)).join("\n"));
    const seen = await counters(resize(texts, 120, false));

    expect(seen.map((entry) => entry.misses)).toEqual(seen.map(() => 200));
    expect(seen.at(-1)?.evictions).toBeGreaterThan(0);

    const long = Array.from({ length: 20 }, (_, index) => `${index} ${"word ".repeat(1000)}`).join("\n");
    const [one, two] = await counters([{ op: "budget", value: 1e9 }, layoutOf(long, { width: 4000, detail: "size" }), stats, layoutOf(long, { width: 4001, detail: "size" }), stats]);

    expect((two?.bytes ?? Infinity) - (one?.bytes ?? 0)).toBeLessThan(bytesOf(long));
  }, TIMEOUT_MS);

  test("[quiet-layouts-stay] layouts nobody asks for while others are resized are still there afterwards", async () => {
    const quiet = Array.from({ length: 200 }, (_, index) => layoutOf(`quiet ${label(index)}`, { width: 150 }));
    const moving = Array.from({ length: 50 }, (_, index) => label(index));
    const operations = [frame, ...quiet, ...resize(moving, 400, false), frame, stats, ...quiet, stats];
    const lines = await rawLab(operations);
    const seen = lines.filter((_, index) => operations[index]?.op === "stats").map(statsOf);

    expect(seen.at(-1)?.evictions).toBeGreaterThan(0);
    expect(seen.at(-1)?.misses).toBe(250);
    expect(seen.at(-1)?.hits).toBe((seen.at(-2)?.hits ?? 0) + quiet.length);

    // Their quads too: nothing was made again.
    for (const line of lines.slice(-1 - quiet.length, -1)) expect(allocationsOf(line)).toEqual([0, 0]);
  }, TIMEOUT_MS);

  test("[left-layout-comes-back] a layout left behind and asked for again is kept like any other", async () => {
    const text = "one text that two nodes show, each at a width of its own";
    const others = Array.from({ length: 400 }, (_, index) => layoutOf(`${index} other`, { width: 90 }));
    const body = (line: string | undefined): string | undefined => line?.replace(/,"allocations":\[[\d,]*\]/u, "");

    const back = await rawLab([
      { op: "budget", value: 50_000 }, frame, layoutOf(text, { width: 100 }), frame, layoutOf(text, { width: 101 }),
      frame, layoutOf(text, { width: 100, name: "back" }), ...others, stats, { op: "again", name: "back" },
    ]);

    expect(statsOf(back.at(-2)).evictions).toBeGreaterThan(0);
    expect(body(back.at(-1))).toBe(body(back[6]));

    const pair = [layoutOf(text, { width: 100 }), layoutOf(text, { width: 200 })];
    const moving = Array.from({ length: 50 }, (_, index) => label(index));
    const steps = Array.from({ length: 300 }, (_, index) => [frame, ...pair, ...moving.map((other) => layoutOf(other, { width: 100 + index }))]);
    const lines = await rawLab([...steps.flat(), stats]);

    expect(statsOf(lines.at(-1)).evictions).toBeGreaterThan(0);

    for (let at = nth(steps, 0).length; at < lines.length - 1; at += nth(steps, 0).length) {
      for (const line of lines.slice(at + 1, at + 3)) expect(allocationsOf(line)).toEqual([0, 0]);
    }
  }, TIMEOUT_MS);

  /** A million lines of one letter: far over what a frame may keep beyond the budget. */
  const huge = layoutOf("i".repeat(MAX_BYTES), { width: 0, detail: "size", name: "huge" });
  const paint = (line: number): Operation => ({ op: "paint", name: "huge", value: line });

  test("[painted-shape-stays] painting lines of a layout far over the budget shapes its paragraph at most once more", async () => {
    const lines = Array.from({ length: 50 }, (_, index) => paint(index * 20_000));
    const [before, after] = await counters([frame, huge, stats, ...lines, stats]);

    expect((after?.misses ?? Infinity) - (before?.misses ?? 0)).toBeLessThanOrEqual(1);
  }, 4 * TIMEOUT_MS);

  test("[painted-bytes-counted] painted lines are counted right, without a walk over the lines of the layout", async () => {
    const text = Array.from({ length: 60 }, (_, index) => "abcdefghij ".repeat(1 + (index % 7))).join("\n");
    const kept = layoutOf(text, { width: 90, detail: "lines", name: "huge" });
    const lines = (await layoutText(text, { width: 90 })).lines;
    const order = lines.map((_, index) => paint(index));
    const QUAD_BYTES = 32;

    // A quad has room for each glyph of its line, and each character of these lines but the hard break is one.
    const glyphs = (from: number): number => lines.slice(from).reduce((sum, { start, end }) => sum + sliceBytes(text, start, end).replace("\n", "").length, 0);

    for (const split of [1, 7, lines.length - 1]) {
      const [some, all, twice] = await counters([frame, kept, ...order.slice(0, split), stats, ...order.slice(split).toReversed(), stats, ...order, stats]);

      expect((all?.bytes ?? 0) - (some?.bytes ?? 0), `from line ${split}`).toBe(glyphs(split) * QUAD_BYTES);
      expect(twice?.bytes).toBe(all?.bytes ?? 0);
    }

    // A walk over the million lines for each painted one does not end within the test's time.
    await rawLab([frame, huge, ...Array.from({ length: 4000 }, (_, index) => paint(index * 250))]);
  }, TIMEOUT_MS);
});

describe("segment.h", () => {
  type Segments = {
    readonly nextGrapheme: readonly number[];
    readonly prevGrapheme: readonly number[];
    readonly nextWord: readonly number[];
    readonly prevWord: readonly number[];
    readonly boundary: readonly boolean[];
    readonly toUtf16: readonly number[];
    readonly fromUtf16: readonly number[];
    readonly utf16Length: number;
  };

  async function segments(text: string): Promise<Segments> {
    const [line] = await rawLab([{ op: "segment", text }]);

    // SAFETY: the tool's segment line (engine/text-lab-cli/text_lab.cc).
    return JSON.parse(line ?? "null") as Segments;
  }


  test("[segment-boundaries] clusters, words and UTF-16 offsets are right at every byte", async () => {
    const flags = "\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}\u{1F1EE}";

    const samples = [
      ...TEXTS.map(([, text]) => text),
      flags,
      `x${flags}y`,
      "\u{1F44D}\u{1F3FD}\u{1F468}\u200D\u{1F469}\u200D\u{1F467}!",
      "\u0915\u094D\u0937\u093F \u0915\u094D\u200D\u0937",
      `a${"\u0301".repeat(200)}b`,
      "\r\n\n\r\0a\u0301",
      "\u1100\u1161\u11A8\uAC00\u11A8",
      "\u0301alone",
    ];

    for (const text of samples) {
      const size = bytesOf(text);
      const made = await segments(text);
      const clusters = [...clusterStarts(text)].sort((a, b) => a - b);

      expect(made.nextGrapheme, JSON.stringify(text)).toEqual(clusters.slice(1));
      expect(made.prevGrapheme, JSON.stringify(text)).toEqual(clusters.slice(0, -1).toReversed());
      expect(made.boundary).toEqual(Array.from({ length: size + 2 }, (_, at) => at <= size && clusters.includes(at)));
      expect(made.utf16Length).toBe(text.length);

      // The JS string itself counts UTF-16. A place inside a code point counts as its start.
      const starts: (readonly [number, number])[] = [];
      let bytes = 0;
      let units = 0;

      for (const point of text) {
        starts.push([bytes, units]);
        bytes += bytesOf(point);
        units += point.length;
      }

      starts.push([bytes, units]);
      const before = (key: 0 | 1, at: number): readonly [number, number] => starts.findLast((start) => start[key] <= at) ?? [0, 0];

      expect(made.toUtf16).toEqual(Array.from({ length: size + 2 }, (_, at) => before(0, at)[1]));
      expect(made.fromUtf16).toEqual(Array.from({ length: size + 2 }, (_, at) => before(1, at)[0]));
    }

    const text = "one, two  don't\n stop 3.14";
    const words = [0, 3, 5, 10, 17, 22].filter((at) => at > 0);

    expect((await segments(text)).nextWord).toEqual([...words, text.length]);
    expect((await segments(text)).prevWord).toEqual([...words.toReversed(), 0]);
  }, TIMEOUT_MS);
});

describe("the tool and the other build", () => {
  test("[layout-matches-wasm] the same layouts on every machine, and from the WebAssembly build", async () => {
    const operations = TEXTS.flatMap(([, text]) => specs.map((style) => layoutOf(text, style)));
    const numbers = (lines: readonly string[]): string => lines.map((line) => line.replace(/,"allocations":\[.*\]/u, "")).join("\n");
    const made = numbers(await rawLab(operations, { fonts: BOTH }));
    const hash = new Bun.CryptoHasher("sha256").update(made).digest("hex");
    const file = join(FIXTURES, "layout-hash.json");

    if (Bun.env["SCX_UPDATE_TEXT_HASH"] === "1") writeFileSync(file, `${JSON.stringify({ sha256: hash })}\n`);
    expect(existsSync(file)).toBe(true);
    // SAFETY: a checked-in object with one string.
    expect(hash).toBe((JSON.parse(readFileSync(file, "utf8")) as { readonly sha256: string }).sha256);

    // The hash says that two builds differ. With both at hand, the numbers say where.
    if (TARGET === "native" && !SANITIZED && wasmIsBuilt()) expect(numbers(await rawLab(operations, { fonts: BOTH, target: "wasm" }))).toBe(made);
  }, TIMEOUT_MS);

  const specs: readonly Style[] = [...WIDTHS.map((width) => ({ width })), { width: 90, max_lines: 2, overflow: "ellipsis", align: "center" }, { direction: "rtl", size_units: 1111 }];

  test("[usage] a bad command line or list of operations exits with 2, a message and no result", async () => {
    const list = join(FIXTURES, "latin-lines.json");
    const font = ["--font", `400:${FONTS.inter}`];

    for (const args of [[], font, ["--ops", list], ["--font", FONTS.inter, "--ops", list], [...font, "--ops"], [...font, "--ops", "no-such-file.json"], [...font, "--ops", list, "--what", "1"], [...font, "--ops", "AGENTS.md"]]) {
      const { code, stdout, stderr } = await runLab(args);

      expect({ args, code, stdout }).toEqual({ args, code: 2, stdout: "" });
      expect(stderr).toContain("scx-text-lab-cli: ");
    }

    // A list of strings is JSON, and not a list of operations.
    expect((await runLab([...font, "--ops", list])).code).toBe(2);
  }, TIMEOUT_MS);
});
