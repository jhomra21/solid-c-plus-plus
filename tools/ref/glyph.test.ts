/**
 * The reference renderer's analytic checks for glyphs (design section 3.5 and D-51), rows R46 to R54 of README.md. Every expected byte
 * is worked by hand. A white glyph at full opacity over black draws each texel's byte in all three channels: alpha is byte / 255, so
 * the source is that and the destination adds nothing.
 */
import { describe, expect, test } from "bun:test";

import { render } from "./render.ts";
import { atlasOf, box, CLIP, glyph, pixelOf, RED, SHADOW, sceneOf } from "./test-scenes.ts";

import type { Atlas, Canvas } from "./test-scenes.ts";
import type { BoxInstance, GlyphInstance, Vec4 } from "./scene.ts";

/** A 3 by 2 glyph at texel (2, 1) of an atlas of side 8 whose other texels are 37, so a read next to it shows. */
const ATLAS = atlasOf(8, 37, { x: 2, y: 1, rows: [[255, 200, 150], [100, 50, 25]] });

const UPRIGHT: Vec4 = [2 / 8, 1 / 8, 3 / 8, 2 / 8];
const AT: Vec4 = [1, 1, 3, 2];
const DARK: Canvas = { width: 5, height: 4 };

type Instances = readonly (BoxInstance | GlyphInstance)[];

function judged(canvas: Canvas, instances: Instances, atlas: Atlas = ATLAS) {
  const frame = render(sceneOf(canvas, instances, atlas));

  expect(frame.findings).toEqual([]);

  return frame;
}

/** The red channel of the whole picture, row by row. */
function reds(canvas: Canvas, instances: Instances, atlas: Atlas = ATLAS): number[][] {
  const frame = judged(canvas, instances, atlas);

  return Array.from({ length: canvas.height }, (_, y) => Array.from({ length: canvas.width }, (__, x) => pixelOf(frame, canvas.width, x, y)[0] ?? -1));
}

/** The two rows a glyph at (1, 1) covers, in the middle of a black picture 5 by 4. */
const inPicture = (top: readonly number[], bottom: readonly number[]) => [[0, 0, 0, 0, 0], [0, ...top, 0], [0, ...bottom, 0], [0, 0, 0, 0, 0]];

describe("glyph texels", () => {
  test("[glyph-texel] unmirrored, pixel i reads column x0 + i and row y0 + j", () => {
    expect(reds(DARK, [glyph(AT, UPRIGHT)])).toEqual(inPicture([255, 200, 150], [100, 50, 25]));
    expect(pixelOf(judged(DARK, [glyph(AT, UPRIGHT)]), 5, 1, 1)).toEqual([255, 255, 255, 255]);
  });

  test("[glyph-texel] mirrored in x, pixel i reads column x0 + 2 - i", () => {
    expect(reds(DARK, [glyph(AT, [5 / 8, 1 / 8, -3 / 8, 2 / 8])])).toEqual(inPicture([150, 200, 255], [25, 50, 100]));
  });

  test("[glyph-texel] mirrored in y, pixel j reads row y0 + 1 - j", () => {
    expect(reds(DARK, [glyph(AT, [2 / 8, 3 / 8, 3 / 8, -2 / 8])])).toEqual(inPicture([100, 50, 25], [255, 200, 150]));
  });

  test("[glyph-texel] mirrored in both", () => {
    expect(reds(DARK, [glyph(AT, [5 / 8, 3 / 8, -3 / 8, -2 / 8])])).toEqual(inPicture([25, 50, 100], [150, 200, 255]));
  });

  test("[uv-whole] an atlas of side 86: a float32 uv times the side is just under the whole texel", () => {
    const uv: Vec4 = [Math.fround(9 / 86), Math.fround(13 / 86), Math.fround(2 / 86), Math.fround(1 / 86)];
    const atlas = atlasOf(86, 37, { x: 9, y: 13, rows: [[210, 90]] });

    expect(uv[0] * 86).toBeLessThan(9);
    expect(uv[1] * 86).toBeLessThan(13);
    expect(reds({ width: 2, height: 1 }, [glyph([0, 0, 2, 1], uv)], atlas)).toEqual([[210, 90]]);
  });

  test("[glyph-off-view] a glyph over the left and top edges draws its far texels, and one over the right edge does not wrap", () => {
    const canvas: Canvas = { width: 4, height: 3 };

    // At (-1, -1) the pixels (0, 0) and (1, 0) are the glyph's (1, 1) and (2, 1).
    expect(reds(canvas, [glyph([-1, -1, 3, 2], UPRIGHT)])).toEqual([[50, 25, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
    // Over the left edge alone, below the first row: a column of -1 would land at the end of the row above.
    expect(reds(canvas, [glyph([-1, 1, 3, 2], UPRIGHT)])).toEqual([[0, 0, 0, 0], [200, 150, 0, 0], [50, 25, 0, 0]]);
    expect(reds(canvas, [glyph([2, 2, 3, 2], UPRIGHT)])).toEqual([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 255, 200]]);
    expect(reds(canvas, [glyph([10, 0, 3, 2], UPRIGHT)])).toEqual([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  });
});

describe("glyph color, opacity and clip", () => {
  const solid = atlasOf(16, 255);
  const eight: Vec4 = [0, 0, 8, 8];
  const half: Vec4 = [0, 0, 8 / 16, 8 / 16];
  const DOT: Vec4 = [0, 0, 1, 1];
  const ONE: Vec4 = [0, 0, 1 / 16, 1 / 16];

  test("[glyph-tint] the color, its alpha, the opacity and the coverage multiply, over a color that is not black", () => {
    // a = 128/255 * 200/255 * 0.5 = 0.196847. Source (200, 100, 50)/255 * a over the bytes (51, 102, 153):
    // red 0.154390 + 0.2 * 0.803153 = 80.33 levels; green 0.077195 + 0.4 * 0.803153 = 101.61; blue 0.038597 + 0.6 * 0.803153 = 132.72.
    const tinted = glyph(DOT, ONE, { color: [200, 100, 50, 128], opacity: 0.5 });
    const frame = judged({ width: 1, height: 1, clear: [0.2, 0.4, 0.6] }, [tinted], atlasOf(16, 200));

    expect(pixelOf(frame, 1, 0, 0)).toEqual([80, 102, 133, 255]);
  });

  test("[glyph-tint] opacity alone", () => {
    // 0.25 * 255 = 63.75.
    expect(reds({ width: 1, height: 1 }, [glyph(DOT, ONE, { opacity: 0.25 })], solid)).toEqual([[64]]);
  });

  test("[glyph-clip] the clip and its radius cut the glyph at pixel centers", () => {
    const clipped = glyph(eight, half, { clip: eight, clip_radius: 4, flags: CLIP });
    const frame = judged({ width: 8, height: 8 }, [clipped], solid);

    // Circle of radius 4 about (4, 4). (0, 0): hypot(3.5, 3.5) - 4 = 0.95, outside. (1, 1): hypot(2.5, 2.5) - 4 = -0.4645, coverage
    // 0.9645, 245.94 levels. (0, 1): hypot(3.5, 2.5) - 4 = 0.3012, coverage 0.1988, 50.70 levels.
    expect([[0, 0], [1, 1], [0, 1], [4, 4]].map(([x, y]) => pixelOf(frame, 8, x!, y!)[0])).toEqual([0, 246, 51, 255]);
    expect(reds({ width: 8, height: 1 }, [glyph(eight, half, { clip: [0, 0, 4, 8], flags: CLIP })], solid)).toEqual([[255, 255, 255, 255, 0, 0, 0, 0]]);
    // Without the flag the clip fields are not read.
    expect(reds({ width: 8, height: 1 }, [glyph(eight, half, { clip: [0, 0, 4, 8] })], solid)).toEqual([[255, 255, 255, 255, 255, 255, 255, 255]]);
  });

  test("[draw-order] a glyph under a box and over it", () => {
    const text = glyph(DOT, ONE);
    const veil = box(DOT, RED, { opacity: 0.25 });
    const atlas = atlasOf(16, 200);
    const one: Canvas = { width: 1, height: 1 };

    // The box over the glyph: red 63.75 + 200 * 0.75 = 213.75, green 150. The glyph over the box's 64: red 200 + 64 * 55/255 = 213.8.
    expect(pixelOf(judged(one, [text, veil], atlas), 1, 0, 0)).toEqual([214, 150, 150, 255]);
    expect(pixelOf(judged(one, [veil, text], atlas), 1, 0, 0)).toEqual([214, 200, 200, 255]);
  });
});

describe("glyph findings", () => {
  const clear: Canvas = { width: 5, height: 4, clear: [0, 0, 1] };

  test("[glyph-refused] [glyph-flags] what paint never emits is a finding and is not drawn", () => {
    const refused: readonly (readonly [GlyphInstance, string])[] = [
      [glyph([1.5, 1, 3, 2], UPRIGHT), "rect is not on whole pixels"],
      [glyph([1, 1.25, 3, 2], UPRIGHT), "rect is not on whole pixels"],
      [glyph([1, 1, 4, 2], UPRIGHT), "rect is 4 by 2 and uv names 3 by 2 texels"],
      [glyph([1, 1, 3, 3], UPRIGHT), "rect is 3 by 3 and uv names 3 by 2 texels"],
      [glyph([1, 1, 0, 0], [2 / 8, 1 / 8, 0, 0]), "rect has no size"],
      [glyph([1, 1, -3, 2], [5 / 8, 1 / 8, -3 / 8, 2 / 8]), "rect has no size"],
      [glyph(AT, [6 / 8, 1 / 8, 3 / 8, 2 / 8]), "uv is outside the atlas"],
      [glyph(AT, [2 / 8, 1 / 8, -3 / 8, 2 / 8]), "uv is outside the atlas"],
      [glyph(AT, [2 / 8, 7 / 8, 3 / 8, 2 / 8]), "uv is outside the atlas"],
      [glyph([Number.NaN, 1, 3, 2], UPRIGHT), "rect is not finite"],
      [glyph(AT, [Number.POSITIVE_INFINITY, 1 / 8, 3 / 8, 2 / 8]), "uv is not finite"],
      [glyph(AT, UPRIGHT, { opacity: Number.NaN }), "opacity is not finite"],
      [glyph(AT, UPRIGHT, { clip: [0, 0, Number.NaN, 4], flags: CLIP }), "clip is not finite"],
      [glyph(AT, UPRIGHT, { clip: [0, 0, 4, 4], clip_radius: Number.NaN, flags: CLIP }), "clip_radius is not finite"],
      [glyph(AT, UPRIGHT, { clip: [0, 0, -1, 4], flags: CLIP }), "clip has a negative size"],
      [glyph(AT, UPRIGHT, { clip: [0, 0, 4, 4], clip_radius: -1, flags: CLIP }), "clip_radius is negative"],
      [glyph(AT, UPRIGHT, { flags: SHADOW }), "flags 1 is not a glyph's"],
    ];

    const untouched = render(sceneOf(clear, [], ATLAS)).rgba;

    for (const [instance, reason] of refused) {
      const frame = render(sceneOf(clear, [instance], ATLAS));

      expect(frame.findings).toEqual([`glyph 0: ${reason}`]);
      expect(frame.rgba).toEqual(untouched);
    }
  });
});

describe("who drew a glyph pixel", () => {
  test("[glyph-safe] safe only where the atlas byte is 0 or 255, and a texel of 0 owns nothing", () => {
    const atlas = atlasOf(8, 37, { x: 0, y: 0, rows: [[255, 0, 128]] });
    const frame = judged({ width: 4, height: 1 }, [glyph([0, 0, 3, 1], [0, 0, 3 / 8, 1 / 8])], atlas);

    expect([...frame.safe]).toEqual([1, 1, 0, 1]);
    expect([...frame.owner]).toEqual([0, -1, 0, -1]);
    expect([...frame.drawsPerPixel]).toEqual([1, 0, 1, 0]);
  });

  test("[glyph-safe] a partial clip coverage or a blend near a tie is not safe", () => {
    const solid = atlasOf(16, 255);
    const eight: Vec4 = [0, 0, 8, 8];
    const frame = judged({ width: 8, height: 8 }, [glyph(eight, [0, 0, 8 / 16, 8 / 16], { clip: eight, clip_radius: 4, flags: CLIP })], solid);

    expect([0, 9, 36].map((pixel) => frame.safe[pixel])).toEqual([1, 0, 1]);
    // 0.5 * 255 = 127.5.
    expect(judged({ width: 1, height: 1 }, [glyph([0, 0, 1, 1], [0, 0, 1 / 16, 1 / 16], { opacity: 0.5 })], solid).safe[0]).toBe(0);
  });
});
