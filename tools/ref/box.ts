/**
 * What one box instance puts on one pixel before blending (plans/cpu-reference-renderer-design.md sections 3.3, 3.4 and 3.6): fill,
 * gradient, border, shadow, clip and opacity, premultiplied and limited to 0 to 1. Written from those sections, never from the
 * shader. The bit values of the flags are the order of schema/instance.json.
 */
import { edgeCoverage, roundedDistance } from "./distance.ts";

import type { BoxInstance, Vec4 } from "./scene.ts";

export const SHADOW_FLAG = 1;
export const GRADIENT_FLAG = 2;
export const CLIP_FLAG = 4;

/** `exact` is true when every coverage used here is 0 or 1, which the safe-pixel rule needs (section 6). */
export type Sample = { readonly color: Vec4; readonly exact: boolean };

type Coverage = { readonly value: number; readonly exact: boolean };

const whole = (value: number): Coverage => ({ value, exact: value === 0 || value === 1 });

/** Past 6, erf is 1 to within 3e-17. */
const ERF_ONE = 6;

/**
 * erf to double precision: 2 / sqrt(pi) e^(-x^2) times the sum of 2^n x^(2n+1) / (1 3 5 ... (2n+1)). Every term has the sign of x,
 * so nothing cancels.
 */
export function erf(x: number): number {
  if (Math.abs(x) >= ERF_ONE) return Math.sign(x);
  let term = x;
  let sum = x;

  for (let n = 1; Math.abs(term) > Math.abs(sum) * 1e-17; n += 1) {
    term *= (2 * x * x) / (2 * n + 1);
    sum += term;
  }

  return (2 / Math.sqrt(Math.PI)) * Math.exp(-x * x) * sum;
}

export function premultiply([r, g, b, a]: Vec4): Vec4 {
  const alpha = a / 255;

  return [(r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha];
}

export const scale = ([r, g, b, a]: Vec4, by: number): Vec4 => [r * by, g * by, b * by, a * by];

const add = (p: Vec4, q: Vec4): Vec4 => [p[0] + q[0], p[1] + q[1], p[2] + q[2], p[3] + q[3]];

/** Where the pixel lies between the two stops, 0 to 1 (section 3.3). */
function gradientAt({ rect, gradient }: BoxInstance, px: number, py: number): number {
  const [gx, gy, from, to] = gradient;
  const hx = rect[2] / 2;
  const hy = rect[3] / 2;
  const length = Math.max(2 * (Math.abs(gx) * hx + Math.abs(gy) * hy), 1e-4);
  const at = 0.5 + ((px - (rect[0] + hx)) * gx + (py - (rect[1] + hy)) * gy) / length;

  if (to - from > 1e-6) return Math.min(1, Math.max(0, (at - from) / (to - from)));

  return at >= from ? 1 : 0;
}

/** The premultiplied fill, or the mix of the two premultiplied stops. */
function fillColor(box: BoxInstance, px: number, py: number): Vec4 {
  if ((box.flags & GRADIENT_FLAG) === 0) return premultiply(box.fill);
  const t = gradientAt(box, px, py);

  return add(scale(premultiply(box.fill), 1 - t), scale(premultiply(box.fill_to), t));
}

/** The coverage of the box inset by the border width, its radii reduced by the same; 0 when nothing is left. */
function innerCoverage({ rect, radii }: BoxInstance, width: number, px: number, py: number): number {
  const [x, y, w, h] = rect;
  const inner: Vec4 = [x + width, y + width, w - 2 * width, h - 2 * width];

  if (inner[2] <= 0 || inner[3] <= 0) return 0;
  const limit = Math.min(w, h) / 2;
  const reduced = (radius: number) => Math.max(Math.min(radius, limit) - width, 0);

  return edgeCoverage(roundedDistance(inner, [reduced(radii[0]), reduced(radii[1]), reduced(radii[2]), reduced(radii[3])], px, py));
}

/** Fill and border together: the border covers the ring, and hides the fill there by its own alpha. */
function boxColor(box: BoxInstance, px: number, py: number): Sample {
  const outer = whole(edgeCoverage(roundedDistance(box.rect, box.radii, px, py)));
  const width = Math.min(box.border_width, box.rect[2] / 2, box.rect[3] / 2);
  const fill = fillColor(box, px, py);

  if (width <= 0) return { color: scale(fill, outer.value), exact: outer.exact };
  const inner = whole(innerCoverage(box, width, px, py));
  const ring = Math.max(outer.value - inner.value, 0);
  const color = add(scale(premultiply(box.border_color), ring), scale(fill, outer.value - ring * (box.border_color[3] / 255)));

  return { color, exact: outer.exact && inner.exact };
}

/** The blur by distance: the Gaussian integral across a straight edge, and the box's own edge without a blur. */
function shadowColor(box: BoxInstance, px: number, py: number): Sample {
  const distance = roundedDistance(box.rect, box.radii, px, py);
  const coverage = whole(box.blur <= 0 ? edgeCoverage(distance) : 0.5 - 0.5 * erf(distance / (box.blur * Math.SQRT2)));

  return { color: scale(premultiply(box.fill), coverage.value), exact: coverage.exact };
}

/** The fields of a clip, as boxes and glyphs carry them. */
type Clipped = Pick<BoxInstance, "clip" | "clip_radius" | "flags">;

type Fields = readonly (readonly [string, readonly number[]])[];

/** The clip fields that are read, by name: none without the flag. */
export function clipFields({ clip, clip_radius: radius, flags }: Clipped): Fields {
  return (flags & CLIP_FLAG) === 0 ? [] : [["clip", clip], ["clip_radius", [radius]]];
}

/** The first of the fields with a value that is not finite, as a finding's words. */
export function notFinite(fields: Fields): string | undefined {
  const broken = fields.find(([, values]) => !values.every((value) => Number.isFinite(value)));

  return broken === undefined ? undefined : `${broken[0]} is not finite`;
}

/** A clip with no area is defined, and is judged; one of negative size is not. */
export function badClip({ clip, clip_radius: radius, flags }: Clipped): string | undefined {
  if ((flags & CLIP_FLAG) === 0) return undefined;

  if (clip[2] < 0 || clip[3] < 0) return "clip has a negative size";

  return radius < 0 ? "clip_radius is negative" : undefined;
}

export function clipCoverage({ clip, clip_radius: radius, flags }: Clipped, px: number, py: number): Coverage {
  if ((flags & CLIP_FLAG) === 0) return whole(1);

  return whole(edgeCoverage(roundedDistance(clip, [radius, radius, radius, radius], px, py)));
}

export const unit = (value: number) => Math.min(1, Math.max(0, value));

/** The source of the blend at the pixel center (px, py). */
export function boxSample(box: BoxInstance, px: number, py: number): Sample {
  const own = (box.flags & SHADOW_FLAG) === 0 ? boxColor(box, px, py) : shadowColor(box, px, py);
  const clip = clipCoverage(box, px, py);
  const [r, g, b, a] = scale(own.color, clip.value * box.opacity);

  return { color: [unit(r), unit(g), unit(b), unit(a)], exact: own.exact && clip.exact };
}
