/**
 * The reference renderer's analytic checks for boxes (design section 3.9) and the edge cases of rows R33 to R42 of README.md. Every
 * expected byte is worked by hand in the comment above it, from the formulas of section 3. A pixel (i, j) has its center at
 * (i + 0.5, j + 0.5).
 */
import { describe, expect, test } from "bun:test";

import { render } from "./render.ts";
import { BLACK, BLUE, box, CLIP, glyph, GRADIENT, GREEN, pixelOf, RED, SHADOW, sceneOf, WHITE } from "./test-scenes.ts";

import type { BoxInstance, Vec4 } from "./scene.ts";
import type { Canvas } from "./test-scenes.ts";

const PAGE: Canvas = { width: 8, height: 8, clear: [1, 1, 1] };
const DARK: Canvas = { width: 8, height: 8 };

/** The pixels named, of a scene that the reference judged without a finding. */
function drawn(canvas: Canvas, rects: readonly BoxInstance[], ...at: readonly (readonly [number, number])[]): number[][] {
  const frame = render(sceneOf(canvas, rects));

  expect(frame.findings).toEqual([]);

  return at.map(([x, y]) => pixelOf(frame, canvas.width, x, y));
}

/** One row of the picture, the channel given. */
function row(canvas: Canvas, rects: readonly BoxInstance[], y: number, channel: number): number[] {
  return drawn(canvas, rects, ...Array.from({ length: canvas.width }, (_, x) => [x, y] as const)).map((pixel) => pixel[channel] ?? -1);
}

describe("fill, coverage and blending", () => {
  test("[analytic] an opaque box on whole pixels has exact bytes inside and no fringe outside", () => {
    const frame = render(sceneOf(PAGE, [box([2, 2, 4, 3], [10, 200, 30, 255])]));
    const inside = (x: number, y: number) => x >= 2 && x < 6 && y >= 2 && y < 5;

    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) expect(pixelOf(frame, 8, x, y)).toEqual(inside(x, y) ? [10, 200, 30, 255] : [255, 255, 255, 255]);
    }
  });

  test("[analytic] a box edge at x = 10.25 covers its pixel by three quarters", () => {
    // Pixel 10: center 10.5, d = 10.25 - 10.5 = -0.25, coverage 0.75; 0.75 * 255 = 191.25. Pixel 9: d = 0.75, coverage 0.
    expect(drawn({ width: 20, height: 4 }, [box([10.25, 0, 6, 4], WHITE)], [9, 1], [10, 1], [11, 1])).toEqual([[0, 0, 0, 255], [191, 191, 191, 255], [255, 255, 255, 255]]);
  });

  test("[analytic] half red over white", () => {
    // Opacity 0.5: s = (0.5, 0, 0, 0.5); green = 0 + 1 * 0.5 = 127.5 levels, which rounds up to 128.
    expect(drawn(PAGE, [box([0, 0, 8, 8], RED, { opacity: 0.5 })], [3, 3])).toEqual([[255, 128, 128, 255]]);
    // Alpha byte 128: a = 128/255; green = 1 - 128/255 = 127/255. Red = 128/255 + 127/255 = 1.
    expect(drawn(PAGE, [box([0, 0, 8, 8], [255, 0, 0, 128])], [3, 3])).toEqual([[255, 127, 127, 255]]);
  });

  test("[per-draw] the output is rounded after every instance, and half a level goes up", () => {
    // White at opacity 0.0019 adds 0.4845 levels to black, which rounds back to 0: ten of them leave 0. Rounded once, they would make 5.
    expect(drawn(DARK, Array.from({ length: 10 }, () => box([0, 0, 8, 8], WHITE, { opacity: 0.0019 })), [3, 3])).toEqual([[0, 0, 0, 255]]);
    // At 0.002, 0.51 levels round to 1; the second adds (1 - 0.002) * 1 + 0.51 = 1.508, which rounds to 2.
    expect(drawn(DARK, Array.from({ length: 2 }, () => box([0, 0, 8, 8], WHITE, { opacity: 0.002 })), [3, 3])).toEqual([[2, 2, 2, 255]]);
  });

  test("[analytic] the clear color is rounded to bytes", () => {
    // 0.5 * 255 = 127.5, up to 128; 0.25 * 255 = 63.75, to 64.
    expect(drawn({ width: 2, height: 2, clear: [0.5, 0.25, 1] }, [], [0, 0])).toEqual([[128, 64, 255, 255]]);
  });

  test("[analytic] opacity multiplies what the instance draws", () => {
    // 0.25 * 255 = 63.75.
    expect(drawn(DARK, [box([0, 0, 8, 8], WHITE, { opacity: 0.25 })], [3, 3])).toEqual([[64, 64, 64, 255]]);
  });
});

describe("corner radii", () => {
  test("[radius-large] a radius far above half a side is a circle", () => {
    const circle = [box([0, 0, 40, 40], WHITE, { radii: [500, 500, 500, 500] })];

    // Radius 20 about (20, 20). Pixel (20, 0): hypot(0.5, 19.5) - 20 = -0.49359, coverage 0.99359, 253.37 levels.
    expect(drawn({ width: 40, height: 40 }, circle, [0, 0], [20, 0], [20, 20])).toEqual([[0, 0, 0, 255], [253, 253, 253, 255], [255, 255, 255, 255]]);
    expect(render(sceneOf({ width: 40, height: 40 }, circle)).rgba).toEqual(render(sceneOf({ width: 40, height: 40 }, [box([0, 0, 40, 40], WHITE, { radii: [20, 20, 20, 20] })])).rgba);
  });

  test("[radius-large] each corner is shaped by its own radius", () => {
    // Radius 4 at the top left only: pixel (0, 0) is hypot(3.5, 3.5) - 4 = 0.95 outside; the other corners are square.
    expect(drawn(DARK, [box([0, 0, 8, 8], WHITE, { radii: [4, 0, 0, 0] })], [0, 0], [7, 0], [7, 7], [0, 7])).toEqual([[0, 0, 0, 255], [255, 255, 255, 255], [255, 255, 255, 255], [255, 255, 255, 255]]);
  });
});

describe("border", () => {
  test("[analytic] an opaque border on a partly covered edge pixel shows no fill", () => {
    const bordered = [box([10.25, 0, 10, 20], RED, { border_width: 3, border_color: GREEN })];

    // Outer coverage 0.75, inner box from x = 13.25: coverage 0 at center 10.5. Ring 0.75; fill weight 0.75 - 0.75 * 1 = 0.
    expect(drawn({ width: 24, height: 20 }, bordered, [10, 10], [15, 10])).toEqual([[0, 191, 0, 255], [255, 0, 0, 255]]);
  });

  test("[analytic] the inner edge of a border is antialiased", () => {
    // Border 2.25 from x = 10: inner edge 12.25. Pixel 12: inner coverage 0.75, ring 0.25: green 63.75, red 191.25.
    expect(drawn({ width: 24, height: 20 }, [box([10, 0, 10, 20], RED, { border_width: 2.25, border_color: GREEN })], [12, 10])).toEqual([[191, 64, 0, 255]]);
  });

  test("[analytic] a translucent border hides the fill in proportion to its own alpha", () => {
    // Ring 1: border (0, 0, 128/255, 128/255) plus fill red times (1 - 128/255 = 127/255).
    expect(drawn({ width: 24, height: 20 }, [box([0, 0, 20, 20], RED, { border_width: 4, border_color: [0, 0, 255, 128] })], [1, 10])).toEqual([[127, 0, 128, 255]]);
  });

  test("[analytic] the inner corner radius is the outer one less the border width", () => {
    // Radius 8, border 4: the inner corner has radius 4 about (8, 8). Pixel (5, 5): hypot(2.5, 2.5) - 4 = -0.464, coverage 0.964:
    // ring 0.036, red 0.964 * 255 = 245.9, green 9.1. With no radius left the pixel would be all fill.
    expect(drawn({ width: 20, height: 20 }, [box([0, 0, 20, 20], RED, { radii: [8, 8, 8, 8], border_width: 4, border_color: GREEN })], [5, 5])).toEqual([[246, 9, 0, 255]]);
  });

  test("[border-wide] a border wider than half the box is one solid color", () => {
    const wide = (rect: Vec4) => [box(rect, BLUE, { border_width: 30, border_color: RED })];

    expect(new Set(row({ width: 20, height: 20 }, wide([0, 0, 20, 20]), 10, 0))).toEqual(new Set([255]));
    expect(new Set(row({ width: 20, height: 20 }, wide([0, 0, 20, 20]), 10, 2))).toEqual(new Set([0]));
    expect(drawn({ width: 40, height: 20 }, wide([0, 0, 40, 20]), [20, 10], [0, 0])).toEqual([[255, 0, 0, 255], [255, 0, 0, 255]]);
    // Five wide: the inset box has no width, on the center of pixel 2, where its distance is 0. Without extent it covers nothing.
    expect(drawn({ width: 5, height: 20 }, wide([0, 0, 5, 20]), [2, 10])).toEqual([[255, 0, 0, 255]]);
  });
});

describe("gradient", () => {
  const across = (fill: Vec4, fill_to: Vec4, from: number, to: number, width = 100) => [box([0, 0, width, 4], fill, { fill_to, gradient: [1, 0, from, to], flags: GRADIENT })];

  test("[analytic] a gradient across a box interpolates between its stops", () => {
    // L = 100, s = (i + 0.5) / 100. Pixel 24 with stops 0 and 1: t = 0.245, 62.475 levels. Stops 0.2 and 0.8: t = 0.045 / 0.6 = 0.075, 19.1.
    expect(drawn({ width: 100, height: 4 }, across(BLACK, WHITE, 0, 1), [24, 1])).toEqual([[62, 62, 62, 255]]);
    expect(drawn({ width: 100, height: 4 }, across(BLACK, WHITE, 0.2, 0.8), [24, 1], [0, 1], [99, 1])).toEqual([[19, 19, 19, 255], [0, 0, 0, 255], [255, 255, 255, 255]]);
  });

  test("[analytic] a diagonal gradient's line spans the box's corners", () => {
    const half = Math.SQRT1_2;

    // Box 4 by 2: L = 2 * (2 + 1) * 0.70711 = 4.24264. Pixel (1, 0): q = (-0.5, -0.5), s = 0.5 - 0.70711 / 4.24264 = 1/3, 85 levels.
    // Pixel (2, 1): q = (0.5, 0.5), s = 2/3, 170 levels.
    expect(drawn({ width: 4, height: 2 }, [box([0, 0, 4, 2], BLACK, { fill_to: WHITE, gradient: [half, half, 0, 1], flags: GRADIENT })], [1, 0], [2, 1])).toEqual([[85, 85, 85, 255], [170, 170, 170, 255]]);
  });

  test("[analytic] a gradient to a transparent stop interpolates premultiplied, so it never raises blue", () => {
    const fade = across(RED, [0, 0, 255, 0], 0, 1);

    // Over black, pixel 24: (1 - 0.245) * 255 = 192.525 red, no blue. Straight interpolation would give blue 47.
    expect(drawn({ width: 100, height: 4 }, fade, [24, 1])).toEqual([[193, 0, 0, 255]]);
    expect(new Set(row({ width: 100, height: 4 }, fade, 1, 2))).toEqual(new Set([0]));
    // Over white: source (1 - t, 0, 0, 1 - t), so red 255 and green = blue = 0.245 * 255 = 62.475.
    expect(drawn({ width: 100, height: 4, clear: [1, 1, 1] }, fade, [24, 1])).toEqual([[255, 62, 62, 255]]);
  });

  test("[stops] equal and reversed stops are a hard step at the first", () => {
    // s of pixels 49 and 50 is 0.495 and 0.505; of 79 and 80, 0.795 and 0.805.
    expect(drawn({ width: 100, height: 4 }, across(BLUE, RED, 0.5, 0.5), [49, 1], [50, 1])).toEqual([[0, 0, 255, 255], [255, 0, 0, 255]]);
    expect(drawn({ width: 100, height: 4 }, across(BLUE, RED, 0.8, 0.2), [79, 1], [80, 1])).toEqual([[0, 0, 255, 255], [255, 0, 0, 255]]);
    // Five wide: s of pixel 2 is exactly 0.5, on the stop, which takes the second color.
    expect(drawn({ width: 5, height: 4 }, across(BLUE, RED, 0.5, 0.5, 5), [1, 1], [2, 1])).toEqual([[0, 0, 255, 255], [255, 0, 0, 255]]);
  });
});

describe("clip", () => {
  const full = (more: Partial<BoxInstance>) => [box([0, 0, 8, 8], WHITE, more)];

  test("[analytic] the clip has its radius on all four corners", () => {
    // Clip [2, 2, 6, 6] radius 3, center (5, 5). Pixel (2, 2): hypot(2.5, 2.5) - 3 = 0.536, outside. Pixel (3, 2): hypot(1.5, 2.5) - 3 =
    // -0.08452, coverage 0.58452, 149.05 levels. The mirror images about (5, 5) are the same.
    const clipped = full({ clip: [2, 2, 6, 6], clip_radius: 3, flags: CLIP });

    expect(drawn({ width: 10, height: 10 }, clipped, [2, 2], [7, 7], [3, 2], [6, 2], [3, 7], [6, 7], [5, 5], [1, 5])).toEqual([
      [0, 0, 0, 255], [0, 0, 0, 255], [149, 149, 149, 255], [149, 149, 149, 255], [149, 149, 149, 255], [149, 149, 149, 255], [255, 255, 255, 255], [0, 0, 0, 255],
    ]);
  });

  test("[analytic] clip coverage multiplies the box's own", () => {
    // Box and clip both end at x = 4.25: pixel 4 has d = 0.25 to each, 0.25 * 0.25 = 0.0625, 15.9 levels. Both start there: 0.75 * 0.75 =
    // 0.5625, 143.4 levels.
    expect(drawn(DARK, [box([0, 0, 4.25, 8], WHITE, { clip: [0, 0, 4.25, 8], flags: CLIP })], [3, 3], [4, 3])).toEqual([[255, 255, 255, 255], [16, 16, 16, 255]]);
    expect(drawn(DARK, [box([4.25, 0, 3, 8], WHITE, { clip: [4.25, 0, 3, 8], flags: CLIP })], [4, 3])).toEqual([[143, 143, 143, 255]]);
  });

  test("[analytic] without the flag the clip fields are not read", () => {
    expect(drawn(DARK, full({ clip: [Number.NaN, 0, -1, 0], clip_radius: Number.NaN }), [0, 0])).toEqual([[255, 255, 255, 255]]);
  });

  test("[no-size] a clip with no area is evaluated as written", () => {
    // Zero wide at x = 4.5: pixel 4's center is on it, d = 0, coverage 0.5.
    expect(drawn(DARK, full({ clip: [4.5, 0, 0, 8], flags: CLIP }), [3, 3], [4, 3])).toEqual([[0, 0, 0, 255], [128, 128, 128, 255]]);
  });
});

describe("instances partly outside the viewport", () => {
  test("[off-view] a box over the edges draws exactly its pixels in view, and nothing wraps", () => {
    expect(row(DARK, [box([-5, -5, 10, 10], WHITE)], 0, 0)).toEqual([255, 255, 255, 255, 255, 0, 0, 0]);
    expect(row(DARK, [box([6, 1, 10, 1], WHITE)], 1, 0)).toEqual([0, 0, 0, 0, 0, 0, 255, 255]);
    expect(row(DARK, [box([6, 1, 10, 1], WHITE)], 2, 0)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test("[off-view] a box wholly outside the viewport draws nothing", () => {
    const frame = render(sceneOf(DARK, [box([20, 20, 4, 4], WHITE), box([-20, 0, 4, 4], WHITE), box([0, -1e30, 4, 4], WHITE)]));

    expect([frame.findings, [...new Set(frame.owner)]]).toEqual([[], [-1]]);
  });
});

describe("what the reference refuses to judge", () => {
  const judged = (rects: readonly BoxInstance[]) => render(sceneOf(DARK, rects));
  const refused = (more: Partial<BoxInstance>, rect: Vec4 = [0, 0, 8, 8]) => judged([box(rect, WHITE, more)]);

  test("[findings-fail] a non-finite rectangle is a finding and draws nothing", () => {
    for (const rect of [[Number.NaN, 0, 8, 8], [0, 0, Number.POSITIVE_INFINITY, 8]] as const) {
      const frame = refused({}, rect);

      expect(frame.findings).toEqual(["box 0: rect is not finite"]);
      expect(pixelOf(frame, 8, 3, 3)).toEqual([0, 0, 0, 255]);
    }
  });

  test("[non-finite] every field that is read is checked", () => {
    const nan = Number.NaN;

    expect(refused({ radii: [0, nan, 0, 0] }).findings).toEqual(["box 0: radii is not finite"]);
    expect(refused({ border_width: nan }).findings).toEqual(["box 0: border_width is not finite"]);
    expect(refused({ opacity: nan }).findings).toEqual(["box 0: opacity is not finite"]);
    expect(refused({ blur: nan, flags: SHADOW }).findings).toEqual(["box 0: blur is not finite"]);
    expect(refused({ gradient: [nan, 0, 0, 1], flags: GRADIENT }).findings).toEqual(["box 0: gradient is not finite"]);
    expect(refused({ clip: [nan, 0, 1, 1], flags: CLIP }).findings).toEqual(["box 0: clip is not finite"]);
    expect(refused({ clip_radius: nan, flags: CLIP }).findings).toEqual(["box 0: clip_radius is not finite"]);
    expect(refused({ gradient: [nan, 0, 0, 1], blur: nan }).findings).toEqual([]);
  });

  test("[no-size] a box without size, a negative radius and a clip of negative size are findings", () => {
    expect(refused({}, [1, 1, 0, 4]).findings).toEqual(["box 0: rect has no size"]);
    expect(refused({}, [1, 1, 4, -2]).findings).toEqual(["box 0: rect has no size"]);
    expect(refused({ radii: [-1, 0, 0, 0] }).findings).toEqual(["box 0: radii is negative"]);
    expect(refused({ clip: [0, 0, -1, 4], flags: CLIP }).findings).toEqual(["box 0: clip has a negative size"]);
    expect(refused({ clip_radius: -1, clip: [0, 0, 4, 4], flags: CLIP }).findings).toEqual(["box 0: clip_radius is negative"]);
  });

  test("[findings-fail] each glyph that cannot be judged and a clear color that is not a number are findings", () => {
    // No atlas, so the texels the uv names are none.
    const unread = glyph([0, 0, 2, 2], [0, 0, 1, 1]);
    const reason = "rect is 2 by 2 and uv names 0 by 0 texels";

    expect(render(sceneOf(DARK, [unread, unread])).findings).toEqual([`glyph 0: ${reason}`, `glyph 1: ${reason}`]);
    expect(render(sceneOf({ width: 2, height: 2, clear: [Number.NaN, 0, 0] }, [])).findings).toEqual(["the clear color is not finite"]);
  });

  test("[edge-ties] a pixel center on a quad edge with half a level at stake is a finding", () => {
    // A black shadow of sigma 8 on white, right side at x = 10.5: its quad ends at 10.5 + 1 + 24 = 35.5, the center of pixel 35.
    // There d = 25 and the coverage is 0.5 erfc(25 / (8 sqrt 2)) = 0.00089: 0.23 levels at opacity 1, 0.91 at opacity 4.
    const shadow = (opacity: number) => render(sceneOf({ width: 40, height: 8, clear: [1, 1, 1] }, [box([-200, -200, 210.5, 408], BLACK, { blur: 8, opacity, flags: SHADOW })]));

    expect(shadow(1).findings).toEqual([]);
    expect(shadow(4).findings).toEqual(["box 0: a pixel center lies on its quad edge at (35, 0) with 0.91 levels at stake"]);
  });
});

describe("who drew a pixel, and whether it must match exactly", () => {
  test("[who-drew] the last instance that changed a pixel owns it", () => {
    const frame = render(sceneOf(DARK, [box([0, 0, 4, 4], WHITE), box([2, 2, 4, 4], RED), box([0, 0, 8, 8], [0, 0, 0, 0])]));
    const at = (x: number, y: number) => [frame.owner[y * 8 + x], frame.drawsPerPixel[y * 8 + x]];

    // The third instance is transparent: it touches every pixel and changes none.
    expect([at(0, 0), at(2, 2), at(5, 5), at(7, 7)]).toEqual([[0, 1], [1, 2], [1, 1], [-1, 0]]);
  });

  test("[who-drew] flat pixels are safe; a partly covered one and a value near a rounding boundary are not", () => {
    const safe = (rects: readonly BoxInstance[], x: number) => render(sceneOf(DARK, rects)).safe[3 * 8 + x];

    expect([safe([box([0, 0, 4.25, 8], WHITE)], 1), safe([box([0, 0, 4.25, 8], WHITE)], 4), safe([box([0, 0, 4.25, 8], WHITE)], 6)]).toEqual([1, 0, 1]);
    // 127.5 levels is on a boundary; 63.75 is a quarter level from one.
    expect([safe([box([0, 0, 8, 8], WHITE, { opacity: 0.5 })], 3), safe([box([0, 0, 8, 8], WHITE, { opacity: 0.25 })], 3)]).toEqual([0, 1]);
  });
});

describe("the two ways of blending", () => {
  const share = (rects: readonly BoxInstance[], canvas: Canvas) => (["exact", "rounded"] as const).map((blend) => render(sceneOf(canvas, rects), blend));

  test("[alpha-rounded] app 1299's red is 197 with the exact source and 200 with the source in bytes", () => {
    // Over (208, 48, 48), three draws of alpha 15.439 levels (that opacity of an opaque fill) with red 208, 192 and 48 of it: 12.594,
    // 11.625 and 2.906 levels. Exact: 12.594 + 208 * (1 - 15.439/255) = 208.00, 208; 11.625 + 195.41 = 207.03, 207; 2.906 + 207 *
    // 0.93946 = 197.37, 197. Rounded: 13, 12 and 3 with alpha 15: 13 + 208 * 240/255 = 208.76, 209; 12 + 209 * 240/255 = 208.71, 209;
    // 3 + 196.71 = 199.71, 200. With the exact alpha under rounded colors the last would be 197.47, 197.
    const draws = [208, 192, 48].map((red) => box([0, 0, 8, 8], [red, 48, 48, 255], { opacity: 15.439 / 255 }));
    const frames = share(draws, { width: 8, height: 8, clear: [208 / 255, 48 / 255, 48 / 255] });

    expect(frames.map((frame) => pixelOf(frame, 8, 3, 3)[0])).toEqual([197, 200]);
  });

  test("[source-rounding] half a level of a source channel goes up", () => {
    // Red at opacity 0.5 over white: s = (127.5, 0, 0, 127.5). Exact: green 255 * 0.5 = 127.5, up to 128. Rounded: red and alpha 128,
    // green 255 * 127/255 = 127.
    const frames = share([box([0, 0, 8, 8], RED, { opacity: 0.5 })], PAGE);

    expect(frames.map((frame) => pixelOf(frame, 8, 3, 3))).toEqual([[255, 128, 128, 255], [255, 127, 127, 255]]);
  });

  test("[source-margin] a source on a rounding tie is safe only when it is not rounded", () => {
    // White at opacity 0.5 over white: 127.5 + 127.5 = 255 exactly, and 128 + 127 = 255. Black at 0.5 over black: the same for alpha
    // alone. 63.75 levels (opacity 0.25 over black) is a quarter level from the tie, which is far enough.
    const safe = (rects: readonly BoxInstance[], canvas: Canvas) => share(rects, canvas).map((frame) => [frame.safe[0], ...pixelOf(frame, 8, 0, 0)]);
    const all = (fill: Vec4, opacity: number) => [box([0, 0, 8, 8], fill, { opacity })];

    expect(safe(all(WHITE, 0.5), PAGE)).toEqual([[1, 255, 255, 255, 255], [0, 255, 255, 255, 255]]);
    expect(safe(all(BLACK, 0.5), DARK)).toEqual([[1, 0, 0, 0, 255], [0, 0, 0, 0, 255]]);
    expect(safe(all(WHITE, 0.25), DARK)).toEqual([[1, 64, 64, 64, 255], [1, 64, 64, 64, 255]]);
  });

  test("the exact way is the default", () => {
    const scene = sceneOf(PAGE, [box([0, 0, 8, 8], RED, { opacity: 0.5 })]);

    expect(render(scene)).toEqual(render(scene, "exact"));
  });
});
