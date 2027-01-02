/**
 * End-to-end test of text that wraps in the tree (Phase 3 M2, plans/phase-3-design.md, 4.1.6 and 4.8.1): real op buffers and real Solid
 * apps are laid out and painted by the engine's own executables.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 11 are the design's table, in its order. Rows that the design holds by a
 * generated tear rule over the new props have a case over fixed trees here first; the generators come with the second stage of M2, and
 * the rule's name is given in words until then.
 *
 *  1. Text that wraps is marked fixed-measure, so Yoga keeps the height of another width. [fixed-measure-on-wrap]
 *  2. The measure function is not pure: what was measured before changes the answer, and Yoga's exact cache keeps a stale size.
 *     [edited-equals-fresh] (tear rule: measure-is-pure)
 *  3. Measure and paint break a text in different places, because points and pixels round differently: at scale 1, 1.25, 1.5 or 2 the
 *     painted lines are not those of a direct layout at the box's width, or a box as wide as its text wraps the last word.
 *     [measure-paint-agree]
 *  4. A Phase 2 picture changes because text wraps by default. [phase2-goldens-hold]
 *  5. A change of text_align or text_overflow runs a Yoga pass. [align-does-not-relayout]
 *  6. Lines outside the clip or the window are painted, or a line that can be seen is left out. [lines-culled]
 *  7. Ink outside its line (tall marks) is culled with the line, or is not damaged when it goes. [ink-bounds-damage]
 *  8. After a change of width, what is painted again differs from a full paint. [width-change-damage] (tear rule: retained-equals-full)
 *  9. The C++ builder and Solid give different trees for the same props, or a prop is refused, ignored or not in the dump.
 *     [builder-and-solid-agree]
 * 10. Text in a row with flex_shrink 0 does not wrap at the parent's width. [wraps-at-parent-width]
 * 11. Text that fits costs more than it did: a measure call that hashes the text, a frame without changes that shapes, looks texts up by
 *     their bytes or allocates. [unchanged-text-is-free] (the times are P7's)
 *
 * Found while planning the code:
 *
 * 12. A change of scale moves a box, breaks lines in other places, or keeps quads or lines made for the old size.
 *     [scale-keeps-lines]
 * 13. A width of 0, less than 0 or NaN from Yoga, or one past the integers, gives a size that is not finite, no line, or an endless loop.
 *     [odd-widths]
 * 14. A text changes while its box does not: the old lines stay, or the change is not damaged. [text-changes-in-same-box]
 * 15. max_lines or text_overflow changes alone: the old lines stay, the box keeps its height, or the ellipsis is missing.
 *     [cap-changes-alone]
 * 16. Hundreds of texts resized together are shaped again in each frame, or the widths passed by push out what is on the screen.
 *     [resize-shapes-nothing]
 * 17. Text in an absolute box wraps at the wrong width: between left and right, with a width, or with neither. [absolute-wraps]
 * 18. Under a scale, a mirror or a squash, lines break where they did not without it, are aligned in the wrong box, or are culled.
 *     [transform-keeps-lines]
 * 19. A pointer to a layout is read after begin_frame, which ended its life: a layout made by measure is used by paint, or one from the
 *     frame before. [layout-pointer-life] and, with layouts evicted in between, [resize-shapes-nothing] (bun run test:asan:services runs both
 *     with the address sanitizer)
 * 20. The atlas fills in the middle of a text: lines painted before that point show other glyphs' pixels, or the second try stops.
 *     [atlas-full-mid-text]
 * 21. A box narrower than the ellipsis, or than one letter, gets a measured width past the one it was offered. [narrower-than-ellipsis]
 * 22. text_wrap changes on a live node and the mark does not follow: a text that no longer wraps keeps its height, or one that starts to
 *     wrap is still fixed. [wrap-toggles]
 * 23. text_overflow changes the measured size although it is not a layout prop, so a box depends on which of two changes came first.
 *     [overflow-keeps-box]
 * 24. The height is not the number of lines times the line height: with a line height that is no whole pixel, lines drift out of the box.
 *     [lines-stay-in-box]
 * 25. Padding on a text counts as room for its lines. [padding-narrows-lines]
 * 26. Two texts with the same content and other boxes take each other's lines. [same-text-two-widths]
 * 27. A node keeps the layout of a text, width, alignment or size that it no longer has: after a rollback, a slot used again, or a
 *     change of a text node deep in it. [refs-follow-changes]
 * 28. A right-to-left text starts at the left edge of its box, or start and end do not follow direction. [direction-in-tree]
 * 29. A hard break in a text gives one line in the tree, or none that text_wrap none keeps. [hard-breaks-in-tree]
 * 30. A prop of text on a view is taken, or a value out of its range reaches the engine. [wrong-props-refused]
 * 31. WebAssembly wraps in other places than native. [wrap-matches-wasm]
 * 32. A text partly off the screen, or in a subtree moved by a live slot, is culled by the width of one line, or is shaped although no
 *     part of it can be seen. [culling-knows-lines]
 *
 * From the review of the first stage, and from making a text cost no more than it did before it wrapped:
 *
 * 33. Lines are broken at scale 1 and painted at the size of the screen, and a painted line is wider than its box by more than the
 *     rounding of its advances can make it. [lines-stay-in-width]
 * 34. Paint keeps what it found for a text (where its lines start, how far they reach, which layout is its own) after a prop, the box,
 *     the padding or the scale that it depends on changed. [found-again-after-change]
 * 35. A text that is found without a look at its style is not noted as used, and is dropped for others while it is on the screen.
 *     [seen-texts-stay]
 * 36. The shape of a text that was only measured is dropped although it is asked for again: a resize shapes its texts in each frame, or
 *     the shape is read after it is gone. At a scale other than 1, where it is dropped. [measured-shapes-go]
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { openWasmSession } from "../tear/hosts/session.ts";
import { SITE } from "../web/build.ts";
import { flatten, PRIMARY, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { layoutOf, layouts } from "./text-lab.ts";
import { appBundle, direct, editedEqualsFresh, LINE_HEIGHT, linesOf, placed, rectOf, specJson, text, view, withoutNodeIds, withTree } from "./text-tree.ts";

import type { Dump } from "./examples.ts";
import type { NodeSpec, Step } from "./fixtures/text-wrap/spec.ts";
import type { Layout, Style } from "./text-lab.ts";

const TIMEOUT_MS = 180_000;
const DIRECTORY = join("artifacts", "e2e", "text-wrap");

const FOX = "The quick brown fox jumps over the lazy dog and then sleeps in the sun";
const WORDS = "one two three four five six seven eight nine ten eleven twelve";
const MARKED = "a\u0301\u0302\u0303 stack of marks over e\u0301\u0302\u0303\u0304 and o";

const SCALES = [1, 1.25, 1.5, 2] as const;

const page = (...children: readonly NodeSpec[]): NodeSpec => view("page", { widthPercent: 100, heightPercent: 100 }, ...children);

/** A column of a width, out of the flow at a place of the page. */
const column = (key: string, left: number, top: number, width: number, ...children: readonly NodeSpec[]): NodeSpec =>
  view(key, { positionType: "absolute", left, top, width }, ...children);

const widths = (key: string, ...list: readonly number[]): Step[] => list.map((width) => ({ [key]: { style: { width } } }));

/** How many lines glyphs are on: a new one where a glyph starts well left of the one before it. */
const rowsOf = (glyphs: readonly (readonly number[])[]): number =>
  glyphs.length === 0 ? 0 : 1 + glyphs.filter((glyph, at) => at > 0 && (glyph[0] ?? 0) < (glyphs[at - 1]?.[0] ?? 0) - 8).length;

const heightOf = (tree: Dump, key: string): number => rectOf(tree, key).height;

/**
 * Widths at which a text would have other lines at a scale than at scale 1, if they were broken in device pixels: advances are rounded
 * at each size. Few widths are like that, so they are looked for.
 */
async function tightWidths(content: string, scale: number): Promise<number[]> {
  const rooms = Array.from({ length: 4096 }, (_, at) => (70 * 64) + at);
  const size = 1024 * scale;
  const broken = (style: (room: number) => Style) => layouts(rooms.map((room) => layoutOf(content, { size_units: 1024, line_height: LINE_HEIGHT, detail: "lines", ...style(room) })));
  const ends = ({ lines }: Layout): string => lines.map((line) => line.start).join();

  const [once, again] = await Promise.all([
    broken((room) => ({ break_size: 1024, break_width: room })),
    broken((room) => ({ size_units: size, break_size: size, break_width: Math.floor(room * scale) })),
  ]);

  // The room is one unit more than the width (engine/tree/src/text_spec.h).
  return rooms.filter((_, at) => once[at] !== undefined && again[at] !== undefined && ends(once[at]) !== ends(again[at])).map((room) => (room - 1) / 64);
}

/**
 * A text with a least width that can be past that of its box. Yoga then asks for it at one width and places it at another, and only a
 * text without the mark is asked for again.
 */
const askedTwice = (flexDirection: "row" | "column", textWrap: "wrap" | "none" = "wrap"): NodeSpec =>
  page(column("c", 0, 0, 300, view("r", { flexDirection, alignItems: "flex_start" }, text("t", "mm mmmm mmm mmmmm", { style: { minWidth: 60 }, props: { textWrap } }))));

/**
 * The most pixels a line can take that was broken at one size to fit a room and is painted at another (engine/text/README.md, "Lines at
 * another size"). HarfBuzz rounds the advance of each glyph and its kerning apart, each by half a unit at most and at both sizes.
 */
function mostPixels({ advances, room, measured, painted }: { readonly advances: number; readonly room: number; readonly measured: number; readonly painted: number }): number {
  const ratio = painted / measured;
  const rounded = 2 * advances * 0.5;

  return ((room * ratio) + (rounded * (1 + ratio))) / 64;
}

/** The least width with the lines that a text has at `most`, so that the longest of them fits with nothing to spare. */
async function fittedWidth(content: string, size: number, most: number): Promise<number> {
  const at = (room: number) => layoutOf(content, { size_units: size, line_height: LINE_HEIGHT, detail: "lines", break_size: size, break_width: room });
  const starts = ({ lines }: Layout): string => lines.map((line) => line.start).join();
  const [loose] = await layouts([at(most * 64)]);

  if (loose === undefined) throw new Error("no layout");
  const widest = Math.max(...loose.lines.map((line) => line.width));
  const rooms = Array.from({ length: 4 * 64 }, (_, step) => ((widest - 2) * 64) + step);
  const found = (await layouts(rooms.map(at))).findIndex((layout) => starts(layout) === starts(loose));

  // The room is one unit more than the width (engine/tree/src/text_spec.h).
  return ((rooms[found] ?? Number.NaN) - 1) / 64;
}

const contentOf = (element: Dump): string => (element.children ?? []).map((child) => child.text ?? "").join("");

/** A text lower than this is on one line, or has a height of its own. */
function oneLineLimit(props: NonNullable<Dump["props"]>): number {
  const line = Number(props["line_height"] ?? 1.3 * Number(props["font_size"] ?? 14));

  return Math.max(1.9 * line, Number(props["height"] ?? 0) + 1);
}

mkdirSync(DIRECTORY, { recursive: true });

describe("measuring", () => {
  test("[fixed-measure-on-wrap] a text that wraps gets the height of its own width, after each change of it", async () => {
    await withTree(page(column("c", 0, 0, 300, text("t", FOX))), widths("c", 100, 300, 60), async (tree) => {
      for (const width of [300, 100, 300, 60]) {
        const expected = await direct(FOX, { width });

        expect(rectOf(await tree.tree(), "t"), `${width} wide`).toEqual({ x: 0, y: 0, width, height: expected.lineCount * LINE_HEIGHT });

        if (width !== 60) await tree.next();
      }
    });

    expect(await editedEqualsFresh(askedTwice("row"), widths("c", 33, 120, 20, 300))).toBeGreaterThan(0);
    expect(await editedEqualsFresh(askedTwice("column"), widths("c", 33, 120, 20, 300))).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("[edited-equals-fresh] the size of a text does not depend on what was measured before", async () => {
    const grow = (flexGrow: number) => ({ style: { flexGrow, flexShrink: 1, flexBasis: 0 } });
    const root = page(view("row", { positionType: "absolute", left: 0, top: 0, width: 300, flexDirection: "row", alignItems: "flex_start" }, text("a", FOX, grow(1)), text("b", WORDS, grow(2)), text("c", "short")));
    const steps: Step[] = [...widths("row", 120, 310, 119), { a: { text: ["new words in the first of them"] } }, { b: { style: { flexGrow: 1 } } }, ...widths("row", 300)];

    expect(await editedEqualsFresh(root, steps)).toBe(steps.length);
  }, TIMEOUT_MS);

  test("[wraps-at-parent-width] text in a row wraps at the width of the parent, with flex_shrink 0 as with 1", async () => {
    const expected = await direct(FOX, { width: 150 });

    for (const flexShrink of [0, 1]) {
      const root = page(view("row", { positionType: "absolute", left: 0, top: 0, width: 150, flexDirection: "row", alignItems: "flex_start" }, text("t", FOX, { style: { flexShrink } })));

      await withTree(root, [], async (tree) => {
        const rect = rectOf(await tree.tree(), "t");

        expect(rect.height, `flex_shrink ${flexShrink}`).toBe(expected.lineCount * LINE_HEIGHT);
        expect(rect.width).toBeLessThanOrEqual(150);
        expect((await tree.painted()).get("t")).toEqual(placed(expected, 0, 0));
      });
    }
  }, TIMEOUT_MS);

  test("[odd-widths] a width of nothing, less than nothing or far too much gives a finite size and a line", async () => {
    const around = (key: string, style: NonNullable<NodeSpec["style"]>, inner: NonNullable<NodeSpec["style"]> = {}) => view(key, { positionType: "absolute", left: 0, top: 0, ...style }, text(`${key}-t`, WORDS, { style: inner }));
    const sides = { paddingLeft: 30, paddingRight: 30 };

    const root = page(
      around("zero", { width: 0 }), around("tiny", { width: 0.001 }), around("padded", { width: 10, ...sides }), around("own-padding", { width: 10 }, sides),
      around("huge", { width: 1e30 }), around("past-int", { width: 3e9 }), around("percent", { width: 100 }, { widthPercent: 0 }), around("limits", { minWidth: 50, maxWidth: 20 }),
    );

    await withTree(root, [], async (tree) => {
      const dump = await tree.tree();

      for (const key of ["zero", "tiny", "padded", "own-padding", "huge", "past-int", "percent", "limits"]) {
        const rect = rectOf(dump, `${key}-t`);

        expect(Object.values(rect).every(Number.isFinite), key).toBe(true);
        expect(rect.width, key).toBeGreaterThanOrEqual(0);
        expect(rect.height, key).toBeGreaterThanOrEqual(LINE_HEIGHT);
        // No line has less than a letter on it.
        expect(rect.height, key).toBeLessThanOrEqual(WORDS.length * LINE_HEIGHT);
      }

      expect(heightOf(dump, "huge-t")).toBe(LINE_HEIGHT);
      expect(heightOf(dump, "past-int-t")).toBe(LINE_HEIGHT);
      expect(heightOf(dump, "zero-t")).toBe((await direct(WORDS, { width: 0 })).lineCount * LINE_HEIGHT);
      expect((await tree.painted({ cull: false })).get("huge-t")?.length).toBe((await direct(WORDS)).lines[0]?.glyphs.length ?? 0);
    });
  }, TIMEOUT_MS);

  test("[absolute-wraps] text in an absolute box wraps between left and right, and at a width, and is as wide as it is with neither", async () => {
    const at = (left: number, top: number, more: NonNullable<NodeSpec["style"]>) => ({ style: { positionType: "absolute", left, top, ...more } }) as const;
    const root = page(view("box", { positionType: "absolute", left: 0, top: 0, width: 200, height: 190 }, text("between", FOX, at(20, 0, { right: 30 })), text("wide", FOX, at(10, 60, { width: 90 })), text("free", "two words", at(10, 170, {}))));

    await withTree(root, [], async (tree) => {
      const dump = await tree.tree();
      const painted = await tree.painted({ cull: false });

      for (const [key, width, left, top] of [["between", 150, 20, 0], ["wide", 90, 10, 60]] as const) {
        const expected = await direct(FOX, { width });

        expect(rectOf(dump, key), key).toEqual({ x: left, y: top, width, height: expected.lineCount * LINE_HEIGHT });
        expect(painted.get(key), key).toEqual(placed(expected, left, top));
      }

      const free = await direct("two words");

      expect(Math.abs(rectOf(dump, "free").width - free.size[0])).toBeLessThan(1);
      expect(painted.get("free")).toEqual(placed(free, 10, 170));
    });
  }, TIMEOUT_MS);

  test("[narrower-than-ellipsis] in a box narrower than the ellipsis or a letter the measured width stays in the box", async () => {
    for (const textOverflow of ["clip", "ellipsis"] as const) {
      const root = page(view("row", { positionType: "absolute", left: 10, top: 10, width: 3, flexDirection: "row", alignItems: "flex_start" }, text("t", FOX, { props: { textOverflow, maxLines: 1 } })));

      await withTree(root, [], async (tree) => {
        expect(rectOf(await tree.tree(), "t"), textOverflow).toEqual({ x: 0, y: 0, width: 3, height: LINE_HEIGHT });
        // The ellipsis is whole, and is all there is.
        expect((await tree.painted()).get("t")?.length, textOverflow).toBe(1);
      });
    }
  }, TIMEOUT_MS);

  test("[lines-stay-in-box] with a line height that is no whole pixel the box has every line, and no line drifts from its place", async () => {
    const lineHeight = 17.3;
    const count = 30;
    const content = Array.from({ length: count }, () => "HH").join("\n");

    for (const scale of SCALES) {
      await withTree(page(column("c", 0, 0, 100, text("t", content, { style: { lineHeight } }))), [], async (tree) => {
        expect(heightOf(await tree.tree(), "t")).toBeCloseTo(count * lineHeight, 2);
        const tops = ((await tree.painted({ cull: false })).get("t") ?? []).filter((_, at) => at % 2 === 0).map((glyph) => glyph[1]);

        expect(tops).toHaveLength(count);

        for (const [index, top] of tops.entries()) expect(Math.abs(top - (tops[0] ?? 0) - (index * lineHeight * scale)), `line ${index} at ${scale}`).toBeLessThanOrEqual(1);
      }, { scale });
    }
  }, TIMEOUT_MS);

  test("[padding-narrows-lines] padding takes room from the lines and moves them", async () => {
    const style = { paddingLeft: 30, paddingRight: 20, paddingTop: 7, paddingBottom: 3 };
    const expected = await direct(FOX, { width: 150 });

    await withTree(page(column("c", 0, 0, 200, text("t", FOX, { style }))), [], async (tree) => {
      expect(rectOf(await tree.tree(), "t")).toEqual({ x: 0, y: 0, width: 200, height: (expected.lineCount * LINE_HEIGHT) + 10 });
      expect((await tree.painted()).get("t")).toEqual(placed(expected, 30, 7));
    });
  }, TIMEOUT_MS);

  test("[hard-breaks-in-tree] a hard break ends a line, whether the text wraps or not", async () => {
    const content = "one\ntwo\n\nfour";
    const expected = await direct(content, { width: 200 });

    for (const textWrap of ["wrap", "none"] as const) {
      await withTree(page(column("c", 0, 0, 200, text("t", content, { props: { textWrap } }))), [], async (tree) => {
        expect(heightOf(await tree.tree(), "t"), textWrap).toBe(4 * LINE_HEIGHT);
        expect((await tree.painted()).get("t"), textWrap).toEqual(placed(expected, 0, 0));
      });
    }
  }, TIMEOUT_MS);

  test("[wrap-toggles] a text that stops or starts to wrap is measured as one that always was so", async () => {
    const wrap = (textWrap: "wrap" | "none" | null): Step => ({ t: { props: { textWrap } } });
    const steps: Step[] = [wrap("none"), ...widths("c", 90), wrap(null), ...widths("c", 140), wrap("none"), wrap("wrap")];

    // The change of width while nothing wraps moves nothing that can be seen.
    expect(await editedEqualsFresh(page(column("c", 0, 0, 120, text("t", FOX), text("below", "below"))), steps)).toBe(steps.length - 1);

    for (const direction of ["row", "column"] as const) {
      expect(await editedEqualsFresh(askedTwice(direction, "none"), [wrap("wrap"), ...widths("c", 33, 120, 20, 300)])).toBeGreaterThan(0);
    }
  }, TIMEOUT_MS);

  test("[overflow-keeps-box] text_overflow changes no box, whichever of two changes came first", async () => {
    // The line that is kept is short, and is wider with an ellipsis.
    const root = page(column("c", 0, 0, 120, text("t", "mm mmmmmmmmmmmmmm", { props: { maxLines: 1 }, style: { alignSelf: "flex_start" } })));
    const overflow: Step = { t: { props: { textOverflow: "ellipsis" } } };
    // A change of its style, so the text is measured again.
    const smaller: Step = { c: { style: { width: 80 } }, t: { style: { fontSize: 15 } } };
    const dumps: string[] = [];

    for (const steps of [[overflow, smaller], [smaller, overflow]]) {
      await withTree(root, steps, async (tree) => {
        const before = rectOf(await tree.tree(), "t");

        await tree.next();

        if (steps[0] === overflow) expect(rectOf(await tree.tree(), "t")).toEqual(before);
        await tree.next();
        dumps.push(withoutNodeIds(await tree.tree()));
      });
    }

    expect(dumps[0]).toBe(dumps[1] ?? "");
  }, TIMEOUT_MS);
});

describe("measure and paint", () => {
  test("[measure-paint-agree] the painted lines are those of a direct layout at the box's width, at every scale", async () => {
    for (const scale of SCALES) {
      for (const width of [47, 83.3, 120, 151.7, 240]) {
        const broken = { break_size: 1024, break_width: Math.floor(width * 64) };
        // The lines of the text at scale 1, which a paint at another scale has to keep.
        const wrapped = await direct(FOX, Number.isInteger(width) ? { width } : broken);
        const sized = await direct(FOX, { ...broken, size_units: 1024 * scale, line_height: LINE_HEIGHT * scale });
        const name = `${width} wide at ${scale}`;

        expect(sized.lines.map((line) => line.start), name).toEqual(wrapped.lines.map((line) => line.start));

        await withTree(page(column("c", 0, 0, width, text("t", FOX))), [], async (tree) => {
          expect(heightOf(await tree.tree(), "t"), name).toBe(wrapped.lineCount * LINE_HEIGHT);
          expect((await tree.painted({ cull: false })).get("t"), name).toEqual(placed(sized, 0, 0));
        }, { scale });
      }
    }

    // A box as wide as its text keeps it on one line, wherever it is.
    const contents = ["Save", "Save as a new file", "jumps over", "AVAVAV To", "3 of 11", "fix the office fire"];
    const places = [0, 0.1, 1 / 3, 7.7];
    const key = (at: number, place: number) => `t${at}-${place}`;
    const root = page(...contents.flatMap((content, at) => places.map((left, place) => view(`r${at}-${place}`, { positionType: "absolute", left: left + (place * 150), top: at * 30, flexDirection: "row", paddingLeft: left }, text(key(at, place), content, { props: { textAlign: place === 3 ? "end" : "start" } })))));
    const glyphs = await Promise.all(contents.map(async (content) => (await direct(content)).lines.flatMap((line) => line.glyphs).length));

    for (const scale of [...SCALES, 1.1, 1.75]) {
      await withTree(root, [], async (tree) => {
        const dump = await tree.tree();
        const painted = await tree.painted({ cull: false });

        for (const [at, content] of contents.entries()) {
          for (const place of places.keys()) {
            const found = painted.get(key(at, place)) ?? [];

            expect([heightOf(dump, key(at, place)), rowsOf(found), found.length], `${content} at ${scale}`).toEqual([LINE_HEIGHT, 1, glyphs[at] ?? 0]);
          }
        }
      }, { scale });
    }
  }, 2 * TIMEOUT_MS);

  test("[scale-keeps-lines] a scale moves no box and ends no line in another place", async () => {
    const root = page(column("a", 0, 0, 111, text("t", FOX)), column("b", 160, 0, 77.7, text("u", WORDS)));
    const dumps = new Set<string>();
    const layouts = { t: await direct(FOX, { width: 111 }), u: await direct(WORDS, { break_size: 1024, break_width: Math.floor(77.7 * 64) }) };

    for (const scale of [...SCALES, 0.75, 3]) {
      await withTree(root, [], async (tree) => {
        dumps.add(withoutNodeIds(await tree.tree()));
        const painted = await tree.painted({ cull: false });

        for (const [key, layout] of Object.entries(layouts)) {
          const found = painted.get(key) ?? [];

          expect(found.length, `${key} at ${scale}`).toBe(layout.lines.flatMap((line) => line.glyphs).length);
          expect(linesOf(found, layout).map(rowsOf), `${key} at ${scale}`).toEqual(layout.lines.map(() => 1));
          expect(rowsOf(found), `${key} at ${scale}`).toBe(layout.lineCount);
        }
      }, { scale });
    }

    expect(dumps.size).toBe(1);

    for (const scale of [1.25, 1.5, 2]) {
      const tight = (await tightWidths(FOX, scale)).filter((_, at, all) => at % Math.ceil(all.length / 3) === 0);

      expect(tight.length, `tight widths at ${scale}`).toBeGreaterThan(0);

      for (const width of tight) {
        const layout = await direct(FOX, { break_size: 1024, break_width: (width * 64) + 1 });

        await withTree(page(column("c", 0, 0, width, text("t", FOX))), [], async (tree) => {
          expect(heightOf(await tree.tree(), "t"), `${width} at ${scale}`).toBe(layout.lineCount * LINE_HEIGHT);
          expect(linesOf((await tree.painted({ cull: false })).get("t") ?? [], layout).map(rowsOf), `${width} at ${scale}`).toEqual(layout.lines.map(() => 1));
        }, { scale });
      }
    }
  }, TIMEOUT_MS);

  test("[lines-stay-in-width] no painted line is wider than its box by more than the rounding of its advances", async () => {
    // Long lines of narrow letters: many advances, and each is rounded.
    const contents = [Array.from({ length: 3 }, () => `${FOX} ${WORDS}`).join(" "), Array.from({ length: 60 }, () => "illi lil").join(" "), Array.from({ length: 30 }, () => "AVAVA To We").join(" ")];
    const units = 64;
    const over: number[] = [];
    let lines = 0;

    for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
      for (const fontSize of [9, 13, 16, 21.3]) {
        const [measured, painted] = [Math.round(fontSize * units), Math.round(fontSize * scale * units)];
        const fitted = await Promise.all(contents.map((content) => fittedWidth(content, measured, 700)));
        const root = page(...contents.map((content, at) => column(`c${at}`, 0, 0, fitted[at] ?? 0, text(`t${at}`, content, { style: { fontSize } }))));

        await withTree(root, [], async (tree) => {
          const found = await tree.painted({ cull: false });

          for (const [at, content] of contents.entries()) {
            const width = fitted[at] ?? 0;
            const room = (width * units) + 1;
            const layout = await direct(content, { size_units: painted, line_height: LINE_HEIGHT * scale, break_size: measured, break_width: room });
            const name = `${content.slice(0, 8)} of ${fontSize} at ${scale}`;

            // What the engine painted is this layout, so the widths of its lines are those on the screen.
            expect(found.get(`t${at}`), name).toEqual(placed(layout, 0, 0));
            expect(layout.lineCount, name).toBeGreaterThan(1);

            for (const line of layout.lines) {
              const most = mostPixels({ advances: line.end - line.start, room, measured, painted });

              lines += 1;
              over.push(line.width - (width * scale));
              expect(line.width, `${name}, line from ${line.start}`).toBeLessThanOrEqual(Math.ceil(most));
            }
          }
        }, { scale });
      }
    }

    expect(lines).toBeGreaterThan(200);
    // The sizes round apart, so a line past its box is among them: a bound that nothing comes near would show nothing.
    expect(Math.max(...over)).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("[transform-keeps-lines] a scale, a mirror and a squash change no line, and cull nothing that can be seen", async () => {
    const box = (key: string, left: number, top: number, style: NonNullable<NodeSpec["style"]>, textAlign: "start" | "end" = "start") =>
      view(`${key}-c`, { positionType: "absolute", left, top, width: 100, ...style }, text(key, FOX, { props: { textAlign } }));

    const root = page(
      box("plain", 0, 0, {}), box("big", 110, 0, { scaleX: 1.5, scaleY: 1.5, originX: 0, originY: 0 }), box("mirror", 0, 100, { scaleX: -1 }), box("upside", 0, 100, { scaleY: -1 }),
      box("squash", 200, 100, { scaleX: 2, scaleY: 0.5 }), box("end", 110, 100, { scaleX: 1, scaleY: 0.5 }, "end"), box("edge", 260, 150, { scaleX: 1.3, scaleY: 1.3 }, "end"),
    );

    const layout = await direct(FOX, { width: 100 });

    await withTree(root, [], async (tree) => {
      const dump = await tree.tree();
      const painted = await tree.painted({ cull: false });

      for (const key of ["plain", "big", "mirror", "upside", "squash", "end", "edge"]) {
        expect(heightOf(dump, key), key).toBe(layout.lineCount * LINE_HEIGHT);
        const lines = linesOf(painted.get(key) ?? [], layout);

        expect(painted.get(key)?.length, key).toBe(layout.lines.flatMap((line) => line.glyphs).length);
        // The glyphs of one line are in one row, and the rows are apart.
        const rows = lines.map((line) => line.reduce((sum, [, top, , height]) => sum + top + (height / 2), 0) / line.length);
        const down = key === "upside" ? rows.toReversed() : rows;

        for (const [at, row] of down.entries()) if (at > 0) expect(row - (down[at - 1] ?? 0), key).toBeGreaterThan(4);
        expect(lines.map((line) => rowsOf(key === "mirror" ? line.toReversed() : line)), key).toEqual(layout.lines.map(() => 1));
      }

      expect((await tree.snap({ cold: true, cull: true })).sha256).toBe((await tree.snap({ cold: true, cull: false })).sha256);

      // Aligned in the box as it is drawn, though the letters are half as large: every line ends at its right edge, 110 + 100.
      const ends = linesOf(painted.get("end") ?? [], layout).map((line) => Math.max(...line.map(([x, , width]) => x + width)));

      for (const end of ends) expect(Math.abs(end - 210)).toBeLessThanOrEqual(3);
    });
  }, TIMEOUT_MS);

  test("[same-text-two-widths] one text in boxes of several widths has the lines of each", async () => {
    const list = [60, 100, 101, 180];
    const expected = await Promise.all(list.map((width) => direct(WORDS, { width })));

    await withTree(page(...list.map((width, at) => column(`c${at}`, 0, 0, width, text(`t${at}`, WORDS)))), [], async (tree) => {
      for (const cold of [false, true]) {
        const painted = await tree.painted({ cold, cull: false });

        for (const [at, layout] of expected.entries()) expect(painted.get(`t${at}`), `${list[at]} wide`).toEqual(placed(layout, 0, 0));
      }
    });
  }, TIMEOUT_MS);

  test("[direction-in-tree] start and end follow the direction of the text, left and right do not", async () => {
    const hebrew = "\u05D0\u05D1\u05D2 \u05D3\u05D4";

    const cases = [
      ["ltr-start", "ltr", "start", "left"], ["ltr-end", "ltr", "end", "right"], ["rtl-start", "rtl", "start", "right"], ["rtl-end", "rtl", "end", "left"],
      ["rtl-left", "rtl", "left", "left"], ["rtl-right", "rtl", "right", "right"], ["rtl-center", "rtl", "center", "center"], ["auto", null, "start", "right"],
    ] as const;

    const root = page(...cases.map(([key, direction, textAlign], at) => column(`c-${key}`, 10, at * 20, 200, text(key, key === "auto" ? hebrew : "abc def", { props: { direction, textAlign } }))));

    await withTree(root, [], async (tree) => {
      const painted = await tree.painted();

      for (const [key, , , side] of cases) {
        const glyphs = painted.get(key) ?? [];
        const [left, right] = [Math.min(...glyphs.map(([x]) => x)) - 10, 210 - Math.max(...glyphs.map(([x, , width]) => x + width))];

        expect(glyphs.length, key).toBeGreaterThan(3);
        expect(left + right, key).toBeGreaterThan(100);

        if (side === "center") expect(Math.abs(left - right), key).toBeLessThanOrEqual(4);
        else expect(side === "left" ? left : right, key).toBeLessThanOrEqual(3);
      }
    });
  }, TIMEOUT_MS);

  test("[wrap-matches-wasm] WebAssembly lays the same tree out with the same boxes", async () => {
    if (!existsSync(join(SITE, "scx.wasm"))) {
      console.log("[wrap-matches-wasm] skipped: the WebAssembly module is not built (bun run web:build)");

      return;
    }

    const root = page(
      ...[33.3, 77.7, 120, 199.9].map((width, at) => column(`c${at}`, at * 20, 0, width, text(`a${at}`, FOX), text(`b${at}`, MARKED, { props: { maxLines: 3 } }), text(`n${at}`, WORDS, { props: { textWrap: "none" }, style: { alignSelf: "flex_start" } }))),
    );

    const session = await openWasmSession(await appBundle(), specJson(root));
    // SAFETY: the dump is the tree JSON of engine/tree/src/dump.cc.
    const wasm = JSON.parse((await session.view()).tree) as Dump;

    await session.close();
    expect(withoutNodeIds(wasm)).toBe(await withTree(root, [], async (tree) => withoutNodeIds(await tree.tree()), { size: { width: 420, height: 400 } }));
  }, TIMEOUT_MS);
});

describe("changes", () => {
  test("[align-does-not-relayout] text_align and text_overflow move lines without a pass of Yoga", async () => {
    for (const textAlign of ["start", "end", "left", "right", "center"] as const) {
      await withTree(page(column("c", 0, 0, 120, text("t", FOX, { props: { textAlign } }))), [], async (tree) => {
        const expected = await direct(FOX, { width: 120, align: textAlign });

        expect(heightOf(await tree.tree(), "t"), textAlign).toBe(expected.lineCount * LINE_HEIGHT);
        expect((await tree.painted()).get("t"), textAlign).toEqual(placed(expected, 0, 0));
      });
    }

    const steps: Step[] = [{ t: { props: { textAlign: "right" } } }, { t: { props: { textAlign: "center" } } }, { t: { props: { textOverflow: "ellipsis" } } }];
    const styles = [{ align: "right" }, { align: "center" }, { align: "center", overflow: "ellipsis" }] as const;

    await withTree(page(column("c", 0, 0, 120, text("t", FOX, { props: { maxLines: 2 } }))), steps, async (tree) => {
      await tree.snap();
      const before = await tree.work();

      for (const style of styles) {
        await tree.next();
        expect((await tree.painted()).get("t"), JSON.stringify(style)).toEqual(placed(await direct(FOX, { width: 120, max_lines: 2, ...style }), 0, 0));
      }

      const after = await tree.work();

      expect([after.passes, after.measures]).toEqual([before.passes, before.measures]);
    });
  }, TIMEOUT_MS);

  test("[width-change-damage] what is painted again after a change of width is the whole paint", async () => {
    const root = page(column("c", 10, 5, 200, text("t", FOX, { props: { textAlign: "end" } }), text("u", WORDS)));

    expect(await editedEqualsFresh(root, widths("c", 150, 149, 60, 220, 61.5), { scale: 1.5 })).toBe(5);
  }, TIMEOUT_MS);

  test("[text-changes-in-same-box] a new text in a box that stays is drawn", async () => {
    const root = page(text("t", FOX, { style: { positionType: "absolute", left: 5, top: 5, width: 120, height: 80 } }));

    expect(await editedEqualsFresh(root, [{ t: { text: [WORDS] } }, { t: { text: ["x"] } }, { t: { text: [""] } }, { t: { text: [FOX] } }])).toBe(4);
  }, TIMEOUT_MS);

  test("[cap-changes-alone] max_lines and text_overflow change the lines, the box and the ellipsis", async () => {
    const steps: Step[] = [{ t: { props: { maxLines: 2 } } }, { t: { props: { textOverflow: "ellipsis" } } }, { t: { props: { maxLines: 1 } } }, { t: { props: { maxLines: 0 } } }, { t: { props: { maxLines: 3, textOverflow: "clip" } } }];
    const styles = [{}, { max_lines: 2 }, { max_lines: 2, overflow: "ellipsis" }, { max_lines: 1, overflow: "ellipsis" }, { overflow: "ellipsis" }, { max_lines: 3 }] as const;
    const root = page(column("c", 0, 0, 120, text("t", FOX)));

    expect(await editedEqualsFresh(root, steps)).toBe(steps.length);

    await withTree(root, steps, async (tree) => {
      for (const [at, style] of styles.entries()) {
        if (at > 0) await tree.next();
        const expected = await direct(FOX, { width: 120, ...style });

        expect(heightOf(await tree.tree(), "t"), JSON.stringify(style)).toBe(expected.lineCount * LINE_HEIGHT);
        expect((await tree.painted()).get("t"), JSON.stringify(style)).toEqual(placed(expected, 0, 0));
      }
    });
  }, TIMEOUT_MS);

  test("[refs-follow-changes] a text drops the lines it had for another text, size, width or owner", async () => {
    const root = page(
      column("c", 0, 0, 150, text("a", ["first ", "second ", "third"]), text("b", FOX), text("d", WORDS)),
      column("later", 160, 0, 90, text("e", FOX, { gone: true }), text("f", "a new one in the place of an old", { gone: true })),
    );

    const steps: Step[] = [
      { a: { text: ["first ", "changed in the middle of it ", "third"] } }, { b: { style: { fontSize: 11 } } }, { b: { style: { fontWeight: 600 } } },
      { b: { gone: true }, e: { gone: false } }, { d: { gone: true }, f: { gone: false } }, { b: { gone: false }, e: { gone: true } }, { c: { style: { width: 80 } }, f: { text: [FOX] } }, { a: { text: ["first ", "second ", "third"] } },
    ];

    expect(await editedEqualsFresh(root, steps)).toBe(steps.length);
  }, TIMEOUT_MS);
});

describe("what paint keeps", () => {
  test("[found-again-after-change] a text that changes in any way that its paint depends on is painted as a new one", async () => {
    const style = (values: NonNullable<Step[string]>["style"]): Step => ({ t: { style: values ?? {} } });
    const props = (values: NonNullable<Step[string]>["props"]): Step => ({ t: { props: values ?? {} } });
    const root = page(column("c", 20, 10, 130, text("t", FOX, { props: { maxLines: 3 } })), column("d", 180, 10, 120, text("u", "one line", { style: { widthPercent: 100 } })));

    const steps: Step[] = [
      props({ textAlign: "end" }), props({ textAlign: null }), props({ textAlign: "center" }), props({ textOverflow: "ellipsis" }), props({ textOverflow: null }), style({ lineHeight: 31 }), style({ lineHeight: null }), style({ fontWeight: 600 }),
      style({ fontSize: 12 }), style({ paddingLeft: 9, paddingTop: 6 }), style({ paddingLeft: null, paddingTop: null }), props({ maxLines: 2 }), props({ textWrap: "none" }), props({ textWrap: "wrap", maxLines: null }),
      { c: { style: { scaleX: 1.2, scaleY: 1.2 } } }, { c: { style: { scaleX: 0.5, scaleY: 1.2 } } }, { c: { style: { scaleX: null, scaleY: null } } }, { c: { style: { width: 70 } } }, { d: { style: { left: 150.4 } } },
      { u: { props: { textAlign: "right" } } }, { d: { style: { width: 60 } } }, { u: { text: ["else"] } }, { u: { props: { textAlign: "left" } } },
    ];

    for (const scale of [1, 1.25]) expect(await editedEqualsFresh(root, steps, { scale }), `at ${scale}`).toBeGreaterThanOrEqual(steps.length - 2);
  }, 2 * TIMEOUT_MS);

  test("[seen-texts-stay] a text that every frame shows is kept, whatever else comes and goes past the budget", async () => {
    const lines = 3000;
    const count = 90;
    const still = Array.from({ length: 30 }, (_, index) => text(`s${index}`, `still ${index}`, { style: { positionType: "absolute", left: 0, top: index * 6 } }));
    // Each has lines of its own and a place of its own far to the right, and one is in sight at a time.
    const long = Array.from({ length: count }, (_, index) => text(`l${index}`, `${"a\nb\n".repeat(lines / 2)}${index}`, { style: { positionType: "absolute", left: 100 + (index * 1000), top: 0 } }));
    const steps: Step[] = Array.from({ length: count - 1 }, (_, index) => ({ moved: { style: { translateX: -(index + 1) * 1000 } } }));

    await withTree(page(...still, view("moved", { positionType: "absolute", left: 0, top: 0 }, ...long)), steps, async (tree) => {
      await tree.snap();

      for (const _step of steps) {
        const before = await tree.work();

        await tree.next();
        await tree.snap();
        // The one that came into sight is read, and none of those that stay.
        expect((await tree.work()).read - before.read).toBe(1);
      }

      expect((await tree.work()).evictions).toBeGreaterThan(count);
    });
  }, TIMEOUT_MS);
});

describe("culling and damage", () => {
  const long = Array.from({ length: 600 }, (_, index) => `line ${index} of a long text`).join("\n");

  test("[lines-culled] only the lines that the clip and the window show are painted, and all of those", async () => {
    const root = page(
      view("clip", { positionType: "absolute", left: 10, top: 15, width: 250, height: 60, clip: true }, text("t", long, { style: { positionType: "absolute", left: 0, top: 0, width: 240 } })),
      column("open", 10, 90, 240, text("u", long)),
    );

    const places = [[0, 0], [2000, 3003.5], [11_940, 11_890]] as const;
    const steps: Step[] = places.slice(1).map(([clipped, open]) => ({ t: { style: { top: -clipped } }, u: { style: { translateY: -open } } }));
    const lengths = (await direct(long, { width: 240 })).lines.map((line) => line.glyphs.length);
    const shown = (from: number, to: number): number => lengths.slice(Math.max(0, Math.floor(from / LINE_HEIGHT)), Math.max(0, Math.ceil(to / LINE_HEIGHT))).reduce((sum, each) => sum + each, 0);

    await withTree(root, steps, async (tree) => {
      for (const [at, [clipped, open]] of places.entries()) {
        if (at > 0) await tree.next();
        const painted = await tree.painted();
        const everything = await tree.painted({ cull: false });

        for (const [key, from, height] of [["t", clipped, 60], ["u", open - 90, 200]] as const) {
          const count = painted.get(key)?.length ?? 0;

          expect(everything.get(key)?.length, key).toBe(shown(0, 12_000));
          expect(count, `${key} from ${from}`).toBeGreaterThanOrEqual(shown(from, from + height));
          expect(count, `${key} from ${from}`).toBeLessThanOrEqual(shown(from - 30, from + height + 30));
        }

        expect((await tree.snap({ cold: true })).sha256).toBe((await tree.snap({ cold: true, cull: false })).sha256);
      }
    });
  }, TIMEOUT_MS);

  test("[ink-bounds-damage] marks that stand out of their line are drawn when the line is not in sight, and go with it", async () => {
    // Lines of 6 points: the letters are far higher than that, and the marks higher still.
    const style = { lineHeight: 6, fontSize: 24, positionType: "absolute", left: 5 } as const;

    const root = page(
      text("up", `${MARKED}\n\n\n\n${MARKED}`, { props: { textWrap: "none" }, style: { ...style, top: 204 } }),
      view("clip", { positionType: "absolute", left: 0, top: 60, width: 320, height: 40, clip: true }, text("down", "gypq\u0323\ngypq", { style: { ...style, top: -14 } })),
    );

    const steps: Step[] = [{ up: { text: [""] } }, { up: { text: [MARKED] }, down: { text: [""] } }, { up: { style: { top: 206 } }, down: { text: ["\n\u0323q"] } }, { up: { gone: true }, down: { gone: true } }];

    for (const scale of [1, 2]) {
      await withTree(root, steps, async (tree) => {
        for (const step of steps.keys()) {
          expect((await tree.snap({ cold: true })).sha256, `before step ${step} at ${scale}`).toBe((await tree.snap({ cold: true, cull: false })).sha256);
          await tree.next();
        }
      }, { scale });

      expect(await editedEqualsFresh(root, steps, { scale }), `at ${scale}`).toBeGreaterThanOrEqual(3);
    }
  }, TIMEOUT_MS);

  test("[culling-knows-lines] a text is drawn when one of its later lines is in sight, and costs no layout when none is", async () => {
    const root = page(
      column("above", 0, -50, 100, text("a", FOX)), column("right", 290, 0, 100, text("b", FOX, { props: { textAlign: "start" } })),
      view("moved", { positionType: "absolute", left: 0, top: 0 }, column("inner", -400, 100, 100, text("m", FOX))), column("off", 0, 900, 100, text("o", FOX)), column("off-left", -500, 0, 100, text("p", WORDS)),
    );

    await withTree(root, [{ moved: { style: { translateX: 450 } } }, { moved: { style: { translateX: 320 } } }], async (tree) => {
      const before = await tree.work();

      for (const step of [0, 1, 2]) {
        if (step > 0) await tree.next();
        const painted = await tree.painted();

        expect(painted.get("a")?.length).toBeGreaterThan(5);
        expect((painted.get("m")?.length ?? 0) > 0, `step ${step}`).toBe(step > 0);
        expect([painted.get("o"), painted.get("p")]).toEqual([[], []]);

        // The two that are seen are read to be laid out, and nothing else is.
        if (step === 0) expect((await tree.work()).read - before.read).toBe(2);
        expect((await tree.snap({ cold: true })).sha256).toBe((await tree.snap({ cold: true, cull: false })).sha256);
      }
    });
  }, TIMEOUT_MS);
});

describe("cost", () => {
  test("[unchanged-text-is-free] a frame without a change reads, shapes and measures no text, and a change costs only its own", async () => {
    const count = 60;
    const root = page(...Array.from({ length: count }, (_, index) => column(`c${index}`, (index % 4) * 75, Math.floor(index / 4) * 4, 60, text(`t${index}`, `label ${index} some`))));

    await withTree(root, [{ t7: { style: { opacity: 0.5 } } }, { t8: { text: ["other"] } }, { c9: { style: { left: 3 } } }], async (tree) => {
      const first = await tree.work();

      expect(first.measures).toBeGreaterThanOrEqual(count);
      expect(first.misses).toBe(count);
      await tree.snap();
      const painted = await tree.work();

      expect(painted.misses).toBe(count);

      for (let frame = 0; frame < 5; frame += 1) await tree.snap({ cold: true });
      expect(await tree.work()).toEqual({ ...painted, hits: painted.hits + (5 * count) });

      // A paint prop: nothing of any text.
      await tree.next();
      await tree.snap();
      const faded = await tree.work();

      expect([faded.passes, faded.measures, faded.read, faded.misses]).toEqual([painted.passes, painted.measures, painted.read, painted.misses]);

      // Another text, that one alone: read for its lines without a limit, for those in its box at most, and to be painted.
      await tree.next();
      await tree.snap();
      const changed = await tree.work();

      expect(changed.misses - faded.misses).toBe(1);
      expect(changed.read - faded.read).toBeGreaterThan(0);
      expect(changed.read - faded.read).toBeLessThanOrEqual(3);

      // A box that moves: a pass of Yoga, and no text read.
      await tree.next();
      await tree.snap();
      const moved = await tree.work();

      expect([moved.passes, moved.read, moved.misses]).toEqual([changed.passes + 1, changed.read, changed.misses]);
    });
  }, TIMEOUT_MS);

  test("[resize-shapes-nothing] texts that are resized together are shaped in their first frame and never again", async () => {
    const count = 300;
    const list = Array.from({ length: 40 }, (_, index) => 60 + index);
    const root = page(view("box", { positionType: "absolute", left: 0, top: 0, width: 300 }, ...Array.from({ length: count }, (_, index) => text(`t${index}`, `${index} ${WORDS} ${FOX}`, { style: { positionType: "absolute", left: 0, top: index % 20, widthPercent: 100 } }))));

    await withTree(root, widths("box", ...list), async (tree) => {
      await tree.snap();

      for (const _width of list) {
        await tree.next();
        await tree.snap();
      }

      const after = await tree.work();

      expect(after.misses).toBe(count);
      // Without an eviction the budget was never reached.
      expect(after.evictions).toBeGreaterThan(0);
    });
  }, TIMEOUT_MS);

  test("[measured-shapes-go] at a scale a label is shaped again when it first wraps, and in no frame after that", async () => {
    const count = 200;
    const list = Array.from({ length: 30 }, (_, index) => 110 - index);
    const labels = Array.from({ length: count }, (_, index) => text(`t${index}`, `label ${index} of several words`, { style: { positionType: "absolute", left: 0, top: index % 20, widthPercent: 100 } }));
    const root = page(view("box", { positionType: "absolute", left: 0, top: 0, width: 300 }, ...labels));

    await withTree(root, widths("box", ...list), async (tree) => {
      await tree.snap();
      const first = await tree.work();

      // At the size of layout and at that of the screen.
      expect(first.misses).toBe(2 * count);
      await tree.next();
      await tree.snap();
      const wrapped = await tree.work();

      // Both again at most, as neither was of use any more.
      expect(wrapped.misses - first.misses).toBeLessThanOrEqual(2 * count);

      for (const _width of list.slice(1)) {
        await tree.next();
        await tree.snap();
      }

      expect((await tree.work()).misses).toBe(wrapped.misses);
      expect((await tree.snap({ cold: true })).sha256).toBe((await tree.snap()).sha256);
    }, { scale: 1.25 });

    expect(await editedEqualsFresh(root, widths("box", 110, 300, 90), { scale: 1.25 })).toBe(3);
  }, TIMEOUT_MS);

  test("[layout-pointer-life] layouts are asked for again after measures, new widths and a change of atlas in between", async () => {
    // A pointer that is kept too long shows under the address sanitizer (bun run test:asan); here the pictures have to hold.
    const all = Array.from({ length: 40 }, (_, index) => index);
    const root = page(...all.map((index) => column(`c${index}`, (index % 4) * 80, Math.floor(index / 4) * 20, 70, text(`t${index}`, `${index} ${FOX}`, { props: { maxLines: 1 + (index % 3), textOverflow: index % 2 === 0 ? "clip" : "ellipsis" } }))));
    const steps: Step[] = [0, 1, 2, 3].map((step) => Object.fromEntries(all.map((index) => [`c${index}`, { style: { width: 50 + (step * 7) + index } }])));

    expect(await editedEqualsFresh(root, steps, { args: ["--atlas-side", "128"] })).toBe(steps.length);
  }, TIMEOUT_MS);

  test("[atlas-full-mid-text] an atlas that fills in the middle of a text draws what a large one does", async () => {
    const letters = Array.from({ length: 26 }, (_, index) => String.fromCodePoint(65 + index)).join(" ");
    const root = page(column("c", 5, 5, 150, text("t", letters, { style: { fontSize: 20, lineHeight: 24 } })));
    const steps: Step[] = [{ t: { text: [letters.toLowerCase()] } }, { t: { text: ["0 1 2 3 4 5 6 7 8 9 @ & % $ # ! ? + = ABC xyz"] } }];

    const run = (side: number) => withTree(root, steps, async (tree) => {
      const pictures = [(await tree.snap()).sha256];

      for (const _step of steps) {
        await tree.next();
        pictures.push((await tree.snap()).sha256);
      }

      return { pictures, resets: (await tree.work()).atlasResets };
    }, { args: ["--atlas-side", String(side)] });

    const [small, large] = [await run(128), await run(1024)];

    expect(large.resets).toBe(0);
    expect(small.resets).toBeGreaterThanOrEqual(1);
    expect(small.pictures).toEqual(large.pictures);
  }, TIMEOUT_MS);
});

describe("the props", () => {
  test("[builder-and-solid-agree] the C++ builder and Solid give the same tree for every value of every prop of text", async () => {
    const dumps: string[] = [];

    for (const executable of ["scx-shorthand-lab", "scx-shorthand-lab-solid"]) {
      const file = join(DIRECTORY, `${executable}.tree.json`);
      const run = await runExecutable(executable, ["--scene", "text", "--tree", file], PRIMARY.environment);

      expect(run.stderr).not.toContain('"type":"error"');
      expect(run.code).toBe(0);
      dumps.push(withoutIds(readText(file)));
    }

    expect(dumps[1]).toBe(dumps[0] ?? "");
    const texts = new Map(flatten(readDump(join(DIRECTORY, "scx-shorthand-lab.tree.json"))).filter((each) => each.type === "text").map((each) => [each.key, each]));

    for (const [key, props] of [["none", { text_wrap: "none" }], ["center", { text_align: "center" }], ["lines", { max_lines: 2 }], ["ellipsis", { max_lines: 2, text_overflow: "ellipsis" }], ["rtl", { direction: "rtl" }]] as const) {
      expect(texts.get(key)?.props, key).toEqual(props);
    }

    const [wrap, none, lines] = ["wrap", "none", "lines"].map((key) => texts.get(key)?.rect?.height ?? 0);

    expect(wrap).toBeCloseTo((none ?? 0) * 3, 2);
    expect(lines).toBeCloseTo((none ?? 0) * 2, 2);
  }, TIMEOUT_MS);

  test("[wrong-props-refused] a text prop on a view or a value outside its range is refused by name", async () => {
    await withTree(page(), [], async (tree) => {
      await tree.host.step({ step: "call", fn: "scxDo.wrong" });
      let line = "";

      for (let waited = 0; line === "" && waited < 5000; waited += 10) {
        line = tree.host.takeConsole()[0]?.text ?? "";
        await Bun.sleep(10);
      }

      // SAFETY: the fixture logs one object of strings.
      const messages = JSON.parse(line) as Readonly<Record<string, string>>;

      expect(messages["onView"]).toMatch(/^textWrap is not a prop of <view> .*it goes on <text>$/u);
      expect(messages["linesOnView"]).toMatch(/^maxLines is not a prop of <view>/u);
      expect(messages["name"]).toContain("textWrap");
      expect(messages["align"]).toContain("textAlign");
      expect(messages["negative"]).toContain("maxLines");
      expect(messages["fraction"]).toContain("maxLines");
      expect(messages["good"]).toBe("");
    });
  }, TIMEOUT_MS);

  test("[phase2-goldens-hold] the texts of every Phase 2 scene are on one line, as they were drawn then", async () => {
    // The pictures are compared with their goldens in paint-lab.test.ts and the other picture tests. This case names a text that wraps.
    const listed = await runExecutable("scx-paint-lab", ["--list-scenes"], PRIMARY.environment);
    const scenes = listed.stdout.split(/\r?\n/u).filter((line) => line !== "" && !line.startsWith("{"));
    let count = 0;

    expect(scenes.length).toBeGreaterThan(10);

    for (const scene of scenes) {
      const file = join(DIRECTORY, `paint-lab-${scene}.tree.json`);

      expect((await runExecutable("scx-paint-lab", ["--scene", scene, "--tree", file], PRIMARY.environment)).code, scene).toBe(0);

      for (const each of flatten(readDump(file)).filter((element) => element.type === "text")) {
        count += 1;
        expect(each.rect?.height, `${scene}: ${contentOf(each)}`).toBeLessThan(oneLineLimit(each.props ?? {}));
      }
    }

    expect(count).toBeGreaterThanOrEqual(5);
  }, TIMEOUT_MS);
});
