/**
 * The rounded-box distance and its edge coverage (design section 3.2), with numbers worked by hand and against a brute-force
 * distance to a sampled outline (section 3.9). Rows R2 and R35.
 */
import { describe, expect, test } from "bun:test";

import { edgeCoverage, roundedDistance } from "./distance.ts";

import type { Vec4 } from "./scene.ts";

type Point = readonly [number, number];

const ARC_STEPS = 2000;

/** The outline as a closed polygon, clockwise from the top left corner: each corner an arc of many chords, joined by the sides. */
function outline([x, y, width, height]: Vec4, radii: Vec4): Point[] {
  const corners: readonly (readonly [number, number, number, number])[] = [
    [x + radii[0], y + radii[0], radii[0], Math.PI],
    [x + width - radii[1], y + radii[1], radii[1], 1.5 * Math.PI],
    [x + width - radii[2], y + height - radii[2], radii[2], 0],
    [x + radii[3], y + height - radii[3], radii[3], 0.5 * Math.PI],
  ];

  return corners.flatMap(([cx, cy, radius, from]) =>
    Array.from({ length: ARC_STEPS + 1 }, (_, step): Point => {
      const angle = from + (step / ARC_STEPS) * 0.5 * Math.PI;

      return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
    }),
  );
}

function toSegment(px: number, py: number, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const along = length === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length));

  return Math.hypot(px - ax - along * dx, py - ay - along * dy);
}

/** Negative inside: the polygon is convex, so a point inside is on the same side of every chord. */
function bruteDistance(polygon: readonly Point[], px: number, py: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  let outside = false;

  for (const [at, from] of polygon.entries()) {
    const to = polygon[(at + 1) % polygon.length] ?? from;

    nearest = Math.min(nearest, toSegment(px, py, from, to));
    outside ||= (to[0] - from[0]) * (py - from[1]) - (to[1] - from[1]) * (px - from[0]) < -1e-12;
  }

  return outside ? nearest : -nearest;
}

describe("rounded-box distance", () => {
  test("[analytic] straight sides, sharp and round corners by hand", () => {
    const rect: Vec4 = [10, 20, 40, 30];

    // 3 left of the left side; 2 inside the top side; 3 and 4 past the sharp top left corner: 5.
    expect(roundedDistance(rect, [0, 0, 0, 0], 7, 35)).toBeCloseTo(3, 12);
    expect(roundedDistance(rect, [0, 0, 0, 0], 30, 22)).toBeCloseTo(-2, 12);
    expect(roundedDistance(rect, [0, 0, 0, 0], 7, 16)).toBeCloseTo(5, 12);
    // Radius 10: the corner's center is (20, 30); the point (12, 24) is 10 from it, on the circle.
    expect(roundedDistance(rect, [10, 10, 10, 10], 12, 24)).toBeCloseTo(0, 12);
    // The box's own corner is hypot(10, 10) - 10 = 4.142135623730951 outside.
    expect(roundedDistance(rect, [10, 10, 10, 10], 10, 20)).toBeCloseTo(4.142135623730951, 12);
  });

  test("[radius-large] each quadrant takes its own radius, limited to half the smaller side", () => {
    const rect: Vec4 = [0, 0, 40, 20];
    const corner = (radii: Vec4, x: number, y: number) => roundedDistance(rect, radii, x, y);

    // Only the named corner is round: its own point is outside by 10 * (sqrt 2 - 1), the other three corners are on the outline.
    for (const [at, [x, y]] of ([[0, 0], [40, 0], [40, 20], [0, 20]] as const).entries()) {
      const radii: Vec4 = [at === 0 ? 10 : 0, at === 1 ? 10 : 0, at === 2 ? 10 : 0, at === 3 ? 10 : 0];
      const others = ([[0, 0], [40, 0], [40, 20], [0, 20]] as const).filter((_, other) => other !== at);

      expect(corner(radii, x, y)).toBeCloseTo(4.142135623730951, 12);
      expect(others.map(([ox, oy]) => corner(radii, ox, oy))).toEqual([0, 0, 0]);
    }

    // 1000 is limited to 10: at the corner (0, 0), hypot(10, 10) - 10.
    expect(corner([1000, 1000, 1000, 1000], 0, 0)).toBeCloseTo(4.142135623730951, 12);
  });

  test("[analytic] the distance by regions equals a brute-force distance to the sampled outline within 1e-3", () => {
    const rect: Vec4 = [3, 5, 37, 23];
    const radii: Vec4 = [9, 0, 11.5, 4];
    const polygon = outline(rect, radii);
    let worst = 0;

    for (let x = -2; x <= 45; x += 1.7) {
      for (let y = 0; y <= 34; y += 1.3) worst = Math.max(worst, Math.abs(roundedDistance(rect, radii, x, y) - bruteDistance(polygon, x, y)));
    }

    expect(worst).toBeLessThan(1e-3);
  });

  test("[analytic] coverage is a one-pixel ramp centered on the edge", () => {
    expect([-3, -0.5, -0.25, 0, 0.25, 0.5, 3].map(edgeCoverage)).toEqual([1, 1, 0.75, 0.5, 0.25, 0, 0]);
  });
});
