/** The model of what paint must emit, against numbers worked by hand from the schema's and CSS's rules. */
import { describe, expect, test } from "bun:test";

import { boxesOf, items, text, textsOf, view } from "./test-dumps.ts";
import { readDump } from "./tree-dump.ts";

const RED = "#ff0000ff";

const close = (got: readonly number[] | undefined, want: readonly number[]) => {
  expect(got).toHaveLength(want.length);

  for (const [at, value] of want.entries()) expect(got?.[at]).toBeCloseTo(value, 4);
};

describe("boxes", () => {
  test("rect, radii fitted to the box and border, at scale 1.5", () => {
    const [box] = boxesOf(items(1.5, view([10, 20, 30, 40], { fill: RED, radius: 30, border_width: 4, border_color: RED })));

    // 10, 20, 30, 40 times 1.5. Radius 30: the top pair needs 60 of a width of 30, so all halve to 15, times 1.5. Border 4 x 1.5.
    close(box?.rect, [15, 30, 45, 60]);
    close(box?.radii, [22.5, 22.5, 22.5, 22.5]);
    expect(box?.borderWidth).toBe(6);
  });

  test("a border wider than half the smaller side is cut to it, and none without a color", () => {
    const found = boxesOf(items(1, view([0, 0, 30, 40], { fill: RED, border_width: 100, border_color: RED }), view([0, 50, 30, 40], { fill: RED, border_width: 3 })));

    expect(found.map((box) => box.borderWidth)).toEqual([15, 0]);
  });

  test("each corner takes its own radius, and CSS shrinks all by the tightest side", () => {
    const [box] = boxesOf(items(1, view([0, 0, 40, 20], { fill: RED, radius: 5, radius_top_left: 30, radius_bottom_left: 10 })));

    // Left side: 30 + 10 = 40 over 20, the tightest (top is 35 of 40): all halve.
    close(box?.radii, [15, 2.5, 2.5, 5]);
  });

  test("opacity is the product down the tree, and 0 hides everything under", () => {
    const found = boxesOf(
      items(1, view([0, 0, 50, 50], { fill: RED, opacity: 0.5 }, view([0, 0, 10, 10], { fill: RED, opacity: 0.5 })), view([0, 60, 50, 50], { fill: RED, opacity: 0 }, view([0, 0, 10, 10], { fill: RED }))),
    );

    expect(found.map((box) => [box.at, box.opacity])).toEqual([
      ["root/0", 0.5],
      ["root/0/0", 0.25],
    ]);
  });

  test("a box without size has no instance, and one without a visible color may be left out", () => {
    const found = boxesOf(items(1, view([0, 0, 0, 10], { fill: RED }), view([0, 20, 10, 10]), view([0, 40, 10, 10], { fill: "#ff000000" }), view([400, 0, 10, 10], { fill: RED })));

    expect(found.map((box) => [box.at, box.optional])).toEqual([
      ["root/1", true],
      ["root/2", true],
      ["root/3", true],
    ]);
  });

  test("a level meter's box is the filled part, from the bottom, with radii fitted to it", () => {
    const [box] = boxesOf(items(1, view([10, 10, 40, 20], { fill: RED, radius: 8, fill_level: 0.25 })));

    // A quarter of 20 is 5, starting 15 down. Radius 8: the sides need 16 of 5, so 8 x 5/16.
    close(box?.rect, [10, 25, 40, 5]);
    close(box?.radii, [2.5, 2.5, 2.5, 2.5]);
  });
});

describe("transforms", () => {
  test("scale about the middle, translate outside it", () => {
    const [box] = boxesOf(items(1, view([10, 10, 40, 20], { fill: RED, scale: 2, translate_x: 5 })));

    // x: 10 + 5 + (1 - 2) x 0.5 x 40 = -5, width 80. y: 10 - 10 = 0, height 40.
    close(box?.rect, [-5, 0, 80, 40]);
  });

  test("a negative scale mirrors the box and moves each radius across", () => {
    const [box] = boxesOf(items(1, view([10, 10, 40, 20], { fill: RED, radius_top_left: 4, scale_x: -1 })));

    close(box?.rect, [10, 10, 40, 20]);
    close(box?.radii, [0, 4, 0, 0]);
  });

  test("radii and border take the smaller factor of an uneven scale", () => {
    const [box] = boxesOf(items(1, view([50, 50, 20, 20], { fill: RED, radius: 4, border_width: 2, border_color: RED, scale_x: 3, scale_y: 2 })));

    close(box?.rect, [30, 40, 60, 40]);
    close(box?.radii, [8, 8, 8, 8]);
    expect(box?.borderWidth).toBe(4);
  });

  test("a scale of 0 on either axis hides the subtree", () => {
    expect(items(1, view([0, 0, 10, 10], { fill: RED, scale_y: 0 }, view([0, 0, 5, 5], { fill: RED })))).toEqual([]);
  });
});

describe("shadows", () => {
  const shadowed = (radius: number, spread: number) => items(2, view([10, 10, 40, 20], { fill: RED, radius, shadow_color: "#000000a0", shadow_x: 3, shadow_y: 5, shadow_blur: 8, shadow_spread: spread }));

  test("offset, spread and sigma, drawn before the box", () => {
    const [shadow, box] = boxesOf(shadowed(4, 2));

    // The box on the device is 20, 20, 80, 40. Offset 6, 10, spread 4: 20+6-4, 20+10-4, 80+8, 40+8. Sigma is half of 8, times 2.
    expect([shadow?.kind, box?.kind]).toEqual(["shadow", "box"]);
    close(shadow?.rect, [22, 26, 88, 48]);
    expect(shadow?.blur).toBe(8);
    // Device radius 8 is at least the spread of 4: 8 + 4.
    close(shadow?.radii, [12, 12, 12, 12]);
  });

  test("a radius smaller than the spread grows by less, and a sharp corner stays sharp", () => {
    // Device radius 2, spread 4: 2 + 4 x (1 + (0.5 - 1)^3) = 2 + 4 x 0.875.
    close(boxesOf(shadowed(1, 2))[0]?.radii, [5.5, 5.5, 5.5, 5.5]);
    close(boxesOf(shadowed(0, 2))[0]?.radii, [0, 0, 0, 0]);
  });

  test("a color with no alpha casts none, and a spread that takes the whole box leaves none", () => {
    const found = boxesOf(items(1, view([0, 0, 10, 10], { shadow_color: "#00000000" }), view([0, 20, 10, 10], { shadow_color: "#000000ff", shadow_spread: -5 })));

    expect(found.map((box) => box.kind)).toEqual(["box", "box"]);
  });
});

describe("gradients", () => {
  const lineAt = (props: Record<string, number>) => boxesOf(items(1, view([0, 0, 40, 20], { fill: RED, gradient_to: "#0000ffff", ...props })))[0]?.gradient?.line;

  test("CSS angles: 0 up, 90 right, 180 down (the default), 270 left, and 30", () => {
    close(lineAt({ gradient_angle: 0 }), [0, -1, 0, 1]);
    close(lineAt({ gradient_angle: 90 }), [1, 0, 0, 1]);
    close(lineAt({}), [0, 1, 0, 1]);
    close(lineAt({ gradient_angle: 270 }), [-1, 0, 0, 1]);
    // sin 30 = 0.5, cos 30 = 0.866025.
    close(lineAt({ gradient_angle: 30 }), [0.5, -0.866025, 0, 1]);
  });

  test("the second stop is raised to the first", () => {
    close(lineAt({ gradient_from_stop: 0.5, gradient_to_stop: 0.25 }), [0, 1, 0.5, 0.5]);
  });

  test("a mirrored axis turns the line, and an uneven scale carries it with the picture", () => {
    close(lineAt({ gradient_angle: 30, scale_x: -1 }), [-0.5, -0.866025, 0, 1]);
    // 45 degrees is (0.7071, -0.7071); x over 2 gives (0.3536, -0.7071), of length 0.7906.
    close(lineAt({ gradient_angle: 45, scale_x: 2 }), [0.447214, -0.894427, 0, 1]);
  });
});

describe("clips", () => {
  const clipped = (inner: number, props: Record<string, number>) =>
    boxesOf(items(1, view([10, 10, 100, 50], { fill: RED, clip: 1, radius: 6 }, view([inner, 20, 100, 50], { fill: RED, clip: 1, radius: 2, ...props }, view([0, 0, 10, 10], { fill: RED })))));

  test("a clip covers the descendants, not the node's own box", () => {
    const [own, child] = clipped(50, {});

    expect(own?.clip).toBeUndefined();
    expect(child?.clip).toEqual({ rect: [10, 10, 100, 50], radius: 6 });
  });

  test("two clips intersect, with the radius of the clip whose edges remain", () => {
    // Window x 60..160 inside 10..110, y 30..80 inside 10..60: 60, 30, 50, 30. Both give edges, so the larger radius.
    expect(clipped(50, {})[2]?.clip).toEqual({ rect: [60, 30, 50, 30], radius: 6 });
  });

  test("an inner clip wholly inside keeps its own radius", () => {
    const [, , grandchild] = boxesOf(items(1, view([0, 0, 100, 100], { clip: 1, radius: 20 }, view([10, 10, 50, 50], { clip: 1, radius: 3 }, view([0, 0, 10, 10], { fill: RED })))));

    expect(grandchild?.clip).toEqual({ rect: [10, 10, 50, 50], radius: 3 });
  });

  test("clips that do not meet draw nothing under the inner one", () => {
    expect(clipped(150, {}).map((box) => box.at)).toEqual(["root/0", "root/0/0"]);
  });

  test("the clip's radius is the largest fitted corner", () => {
    const [, child] = boxesOf(items(2, view([0, 0, 40, 20], { clip: 1, radius: 1, radius_bottom_right: 8 }, view([0, 0, 10, 10], { fill: RED }))));

    // 1 and 8 fit both sides; 8 x 2.
    expect(child?.clip).toEqual({ rect: [0, 0, 80, 40], radius: 16 });
  });
});

describe("texts", () => {
  test("color, glyph counts and reach", () => {
    const [run] = textsOf(items(1, text([10, 10, 60, 20], "ab cd", { font_size: 10 })));

    expect(run?.color).toEqual([0, 0, 0, 255]);
    expect(run?.glyphs).toEqual({ least: 1, most: 4 });
    // Em 10. The line may be (5 + 1) x 20 = 120 long: 10 - 10 to 130 + 10. Tall 12.5: min(10, 17.5) - 10 to max(30, 22.5) + 10.
    close(run?.reach, [0, 0, 140, 40]);
  });

  test("a text out of view, of spaces or of another script needs no glyph", () => {
    const found = textsOf(items(1, text([400, 0, 60, 20], "abc"), text([0, 0, 60, 20], "   "), text([0, 0, 60, 20], "日本"), text([0, 0, 60, 20], "")));

    expect(found.map((run) => run.glyphs.least)).toEqual([0, 0, 0]);
    expect(found.map((run) => run.glyphs.most)).toEqual([3, 0, Number.POSITIVE_INFINITY]);
  });

  test("a text's own clip covers its glyphs and not its box", () => {
    const found = items(1, text([5, 5, 60, 20], "a", { fill: RED, clip: 1 }));

    expect(boxesOf(found)[0]?.clip).toBeUndefined();
    expect(textsOf(found)[0]?.clip).toEqual({ rect: [5, 5, 60, 20], radius: 0 });
  });
});

describe("the dump's reader", () => {
  test("[prop-unknown] refuses a prop the model has no rule for", () => {
    const dump = JSON.stringify(view([0, 0, 1, 1], { caret_color: RED }));

    expect(() => readDump(dump)).toThrow("caret_color");
  });
});
