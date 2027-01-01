/** The pairing of instances with the model's items: each fault of README.md's rows R97 to R109 is found in a hand-made scene. */
import { describe, expect, test } from "bun:test";

import { items, text, view } from "./test-dumps.ts";
import { atlasOf, box, CLIP, glyph, sceneOf, SHADOW } from "./test-scenes.ts";
import { matchScene } from "./tree-match.ts";
import type { BoxInstance, GlyphInstance, Vec4 } from "./scene.ts";
import type { Item } from "./tree-model.ts";

const RED: Vec4 = [255, 0, 0, 255];
const INK: Vec4 = [0, 0, 0, 255];
const SHADE: Vec4 = [0, 0, 0, 160];
const SIDE = 64;

// A shadowed box, then two texts that look alike, the second 40 points lower.
const TREE: Item[] = items(
  1,
  view([100, 20, 50, 30], { fill: "#ff0000ff", shadow_color: "#000000a0", shadow_y: 4, shadow_blur: 6 }),
  text([10, 100, 60, 20], "ab", { font_size: 10 }),
  text([10, 140, 60, 20], "cd", { font_size: 10 }),
);

// The shadow is the box 4 down with sigma 3.
const shadow = (more: Partial<BoxInstance> = {}) => box([100, 24, 50, 30], SHADE, { blur: 3, flags: SHADOW, ...more });
const filled = (rect: Vec4 = [100, 20, 50, 30], more: Partial<BoxInstance> = {}) => box(rect, RED, more);
const letter = (x: number, y: number, more: Partial<GlyphInstance> = {}) => glyph([x, y, 5, 7], [0, 0, 5 / SIDE, 7 / SIDE], { color: INK, ...more });
const word = (y: number) => [letter(11, y), letter(17, y)];

function problemOf(instances: readonly (BoxInstance | GlyphInstance)[], tree: readonly Item[] = TREE): string | undefined {
  return matchScene(sceneOf({ width: 320, height: 200 }, instances, atlasOf(SIDE, 0)), tree).problem;
}

const HONEST = [shadow(), filled(), ...word(104), ...word(144)];

describe("a scene that matches", () => {
  test("pairs every instance and counts them", () => {
    const matched = matchScene(sceneOf({ width: 320, height: 200 }, HONEST, atlasOf(SIDE, 0)), TREE);

    expect(matched).toEqual({ problem: undefined, boxes: 1, shadows: 1, glyphs: 4 });
  });

  test("[glyph-split] one glyph and three of the same look are split between two texts", () => {
    expect(problemOf([shadow(), filled(), letter(11, 104), letter(11, 144), letter(17, 144)])).toBeUndefined();
  });

  test("[tolerance] 5e-4 of a pixel passes", () => {
    expect(problemOf([shadow(), filled([100.0005, 20, 50, 30]), ...word(104), ...word(144)])).toBeUndefined();
  });

  test("[invisible-may] an instance that cannot be seen may be there or not, and is still checked", () => {
    const tree = items(1, view([10, 10, 20, 20]));
    const empty = box([10, 10, 20, 20], [0, 0, 0, 0]);

    expect(problemOf([], tree)).toBeUndefined();
    expect(problemOf([empty], tree)).toBeUndefined();
    expect(problemOf([box([11, 10, 20, 20], [0, 0, 0, 0])], tree)).toBeDefined();
  });
});

describe("a number that is wrong", () => {
  const withBox = (wrong: BoxInstance) => problemOf([shadow(), wrong, ...word(104), ...word(144)]);

  test("[tolerance] 2e-3 of a pixel fails and names the node and the field", () => {
    expect(withBox(filled([100.002, 20, 50, 30]))).toStartWith("root/0 box: rect must be 100, 20, 50, 30");
  });

  test("[nan-fails] a NaN fails", () => {
    expect(withBox(filled([Number.NaN, 20, 50, 30]))).toStartWith("root/0 box: rect");
  });

  test("[colors] radii, border, opacity, fill and an unasked flag each fail", () => {
    expect(withBox(filled(undefined, { radii: [1, 0, 0, 0] }))).toContain("radii");
    expect(withBox(filled(undefined, { border_width: 1 }))).toContain("border_width");
    expect(withBox(filled(undefined, { opacity: 0.999 }))).toContain("opacity");
    expect(withBox(box([100, 20, 50, 30], INK))).toContain("fill");
    expect(withBox(filled(undefined, { flags: CLIP, clip: [0, 0, 320, 200] }))).toContain("clipped");
  });

  test("a shadow on the wrong axis and a wrong sigma fail", () => {
    const rest = [filled(), ...word(104), ...word(144)];

    expect(problemOf([box([104, 20, 50, 30], SHADE, { blur: 3, flags: SHADOW }), ...rest])).toStartWith("root/0 shadow: rect");
    expect(problemOf([shadow({ blur: 6 }), ...rest])).toStartWith("root/0 shadow: blur must be 3, is 6");
  });

  test("a mirrored gradient and a clip radius from another node fail", () => {
    const tree = items(1, view([0, 0, 40, 40], { clip: 1, radius: 8 }, view([0, 0, 20, 20], { fill: "#ff0000ff", radius: 2, gradient_to: "#ff0000ff", gradient_angle: 90 })));
    const child = (line: Vec4, radius: number) => box([0, 0, 20, 20], RED, { radii: [2, 2, 2, 2], gradient: line, fill_to: RED, flags: 2 | CLIP, clip: [0, 0, 40, 40], clip_radius: radius });

    expect(problemOf([child([1, 0, 0, 1], 8)], tree)).toBeUndefined();
    expect(problemOf([child([-1, 0, 0, 1], 8)], tree)).toContain("gradient");
    expect(problemOf([child([1, 0, 0, 1], 2)], tree)).toContain("clip_radius must be 8, is 2");
  });
});

describe("an instance that is missing, extra or out of order", () => {
  test("[missing] a box, a shadow and a text each", () => {
    expect(problemOf([shadow(), ...word(104), ...word(144)])).toStartWith("root/0 box: missing");
    expect(problemOf([filled(), ...word(104), ...word(144)])).toStartWith("root/0 shadow: missing");
    expect(problemOf([shadow(), filled(), ...word(104)])).toStartWith("root/2 text: missing");
    expect(problemOf([shadow(), filled(), ...word(144)])).toStartWith("root/1 text: missing");
  });

  test("[extra] a doubled box and a box at the end", () => {
    expect(problemOf([shadow(), filled(), filled(), ...word(104), ...word(144)])).toBeDefined();
    expect(problemOf([...HONEST, filled()])).toStartWith("an instance nothing in the tree asks for");
  });

  test("[order] a shadow after its box, texts swapped and glyphs before the box", () => {
    expect(problemOf([filled(), shadow(), ...word(104), ...word(144)])).toBeDefined();
    expect(problemOf([shadow(), filled(), ...word(144), ...word(104)])).toBeDefined();
    expect(problemOf([shadow(), ...word(104), filled(), ...word(144)])).toBeDefined();
  });

  test("[glyph-count] more glyphs than letters fail", () => {
    expect(problemOf([...HONEST, letter(23, 144)])).toBeDefined();
  });
});

describe("a glyph that is wrong", () => {
  const first = (wrong: GlyphInstance) => problemOf([shadow(), filled(), wrong, letter(17, 104), ...word(144)]);

  test("[glyph-fields] off whole pixels, another size than its texels, mirrored, another color", () => {
    expect(first(letter(11.5, 104))).toContain("on whole pixels");
    expect(first(glyph([11, 104, 5, 7], [0, 0, 10 / SIDE, 7 / SIDE], { color: INK }))).toContain("texel size");
    expect(first(glyph([11, 104, 5, 7], [0, 0, -5 / SIDE, 7 / SIDE], { color: INK }))).toContain("texel size");
    expect(first(letter(11, 104, { color: RED }))).toContain("color");
  });

  test("[glyph-reach] far from its node", () => {
    expect(first(letter(250, 104))).toContain("reach must be inside");
  });
});
