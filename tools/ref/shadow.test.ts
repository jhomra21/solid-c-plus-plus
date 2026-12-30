/**
 * The shadow (design section 3.4) against the exact Gaussian integral, and the model's own error at a corner (section 3.9, rows R22,
 * R38 and R41 of README.md). Phi is the standard normal distribution; its values here are the textbook ones.
 */
import { describe, expect, test } from "bun:test";

import { boxSample, erf } from "./box.ts";
import { render } from "./render.ts";
import { BLACK, box, pixelOf, SHADOW, sceneOf } from "./test-scenes.ts";

/** A black shadow whose right and bottom sides are at x = 0 and y = 0, far larger than any blur: a quarter plane. */
const quarter = (sigma: number) => box([-10_000, -10_000, 10_000, 10_000], BLACK, { blur: sigma, flags: SHADOW });

const coverage = (sigma: number, x: number, y: number) => boxSample(quarter(sigma), x, y).color[3];

/** The area of the standard normal density above z, by Simpson's rule. */
function above(z: number): number {
  const steps = 4000;
  const step = (12 - z) / steps;
  const density = (at: number) => Math.exp((-at * at) / 2) / Math.sqrt(2 * Math.PI);
  let sum = density(z) + density(12);

  for (let at = 1; at < steps; at += 1) sum += density(z + at * step) * (at % 2 === 1 ? 4 : 2);

  return (sum * step) / 3;
}

describe("shadow", () => {
  test("[analytic] erf has the textbook values to double precision", () => {
    // erf(0.5), erf(1), erf(2) and erf(3) from the tables.
    const table = [[0, 0], [0.5, 0.5204998778130465], [1, 0.8427007929497149], [2, 0.9953222650189527], [3, 0.9999779095030014]] as const;

    for (const [x, value] of table) {
      expect(erf(x)).toBeCloseTo(value, 14);
      expect(erf(-x)).toBeCloseTo(-value, 14);
    }

    expect([erf(30), erf(-30)]).toEqual([1, -1]);
  });

  test("[analytic] across a straight edge of a very large box it is the exact Gaussian integral", () => {
    // Far from the other sides (y = -500) the blurred half plane at distance d is 1 - Phi(d / sigma).
    for (const sigma of [2, 8, 32]) {
      for (let d = -4 * sigma; d <= 4 * sigma; d += sigma / 4) expect(Math.abs(coverage(sigma, d, -500) - above(d / sigma))).toBeLessThan(1e-6);
    }

    // 1 - Phi at 0, 1, 2 and 3 sigma.
    expect([0, 8, 16, 24].map((d) => coverage(8, d, -500).toFixed(9))).toEqual(["0.500000000", "0.158655254", "0.022750132", "0.001349898"]);
  });

  test("[model-stated] its error at a corner, against the Gaussian blur of the box, for sigma 2, 8 and 32", () => {
    // The true value near the corner is the product of the two half planes, (1 - Phi(x / sigma)) (1 - Phi(y / sigma)); the model uses
    // the distance. At the corner: 0.5 against 0.25. At the pixel center nearest inside it, (-0.5, -0.5): p against p * p with
    // p = Phi(0.5 / sigma), and Phi(0.25) = 0.598706, Phi(0.0625) = 0.524918, Phi(0.015625) = 0.506233.
    const stated = [{ sigma: 2, pixel: 0.598706 * 0.401294 }, { sigma: 8, pixel: 0.524918 * 0.475082 }, { sigma: 32, pixel: 0.506233 * 0.493767 }];

    for (const { sigma, pixel } of stated) {
      const error = (x: number, y: number) => Math.abs(coverage(sigma, x, y) - above(x / sigma) * above(y / sigma));
      const offsets = Array.from({ length: 65 }, (_, at) => (at - 32) * (sigma / 8));
      const centers = Array.from({ length: 32 }, (_, at) => at - 15.5);
      const worstAnywhere = Math.max(...offsets.flatMap((x) => offsets.map((y) => error(x, y))));
      const worstAtCenters = Math.max(...centers.flatMap((x) => centers.map((y) => error(x, y))));

      console.log(`shadow model, sigma ${sigma}: largest error at a corner ${worstAnywhere.toFixed(6)} (${(worstAnywhere * 255).toFixed(2)} levels), at pixel centers ${worstAtCenters.toFixed(6)} (${(worstAtCenters * 255).toFixed(2)} levels)`);
      expect(worstAnywhere).toBeCloseTo(0.25, 6);
      expect(worstAtCenters).toBeCloseTo(pixel, 5);
    }
  });

  test("[sigma-zero] a blur of 0 or less is the box's own hard edge", () => {
    // Right side at x = 10.25 over white: d = 0.25 at pixel 10, coverage 0.25, so black leaves 0.75 * 255 = 191.25.
    for (const blur of [0, -3]) {
      const frame = render(sceneOf({ width: 16, height: 4, clear: [1, 1, 1] }, [box([0, -10, 10.25, 30], BLACK, { blur, flags: SHADOW })]));

      expect(frame.findings).toEqual([]);
      expect([pixelOf(frame, 16, 9, 1), pixelOf(frame, 16, 10, 1), pixelOf(frame, 16, 11, 1)]).toEqual([[0, 0, 0, 255], [191, 191, 191, 255], [255, 255, 255, 255]]);
    }
  });

  test("[shadow-reach] the quad reaches three sigma past the box, so the tail is drawn", () => {
    // Sigma 4, right side at x = 20, black on white. Pixel 28: d = 8.5, 1 - Phi(2.125) = 0.016793, so 255 * 0.983207 = 250.7.
    const frame = render(sceneOf({ width: 40, height: 4, clear: [1, 1, 1] }, [box([-200, -200, 220, 404], BLACK, { blur: 4, flags: SHADOW })]));

    expect(pixelOf(frame, 40, 28, 1)).toEqual([251, 251, 251, 255]);
  });
});
