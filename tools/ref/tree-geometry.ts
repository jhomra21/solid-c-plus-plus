/**
 * Boxes, corner radii and clips of the model, in 32-bit floats as the instances are. The frame of a node is the one documented in
 * engine/tree/include/scx/tree/transform.h: window = scale * local + offset per axis, translate applied outside scale.
 */
import type { DumpElement } from "./tree-dump.ts";
import type { Vec4 } from "./scene.ts";

const f = Math.fround;

export type Frame = { readonly sx: number; readonly sy: number; readonly tx: number; readonly ty: number };

export const IDENTITY: Frame = { sx: 1, sy: 1, tx: 0, ty: 0 };

export function numberOf(node: DumpElement, name: string, otherwise: number): number {
  const value = node.props[name];

  return value === undefined ? otherwise : f(Number(value));
}

export function childFrame(parent: Frame, node: DumpElement): Frame {
  const scale = numberOf(node, "scale", 1);
  const sx = numberOf(node, "scale_x", scale);
  const sy = numberOf(node, "scale_y", scale);
  const growX = f(f(f(1 - sx) * numberOf(node, "origin_x", 0.5)) * f(node.rect.width));
  const growY = f(f(f(1 - sy) * numberOf(node, "origin_y", 0.5)) * f(node.rect.height));

  return {
    sx: f(parent.sx * sx),
    sy: f(parent.sy * sy),
    tx: f(f(f(parent.tx + f(parent.sx * f(node.rect.x))) + f(parent.sx * numberOf(node, "translate_x", 0))) + f(parent.sx * growX)),
    ty: f(f(f(parent.ty + f(parent.sy * f(node.rect.y))) + f(parent.sy * numberOf(node, "translate_y", 0))) + f(parent.sy * growY)),
  };
}

/** The one factor of lengths that cannot stretch on one axis. */
export const uniform = (frame: Frame): number => Math.min(Math.abs(frame.sx), Math.abs(frame.sy));

/** A local box through the frame and the device scale, with a positive size. */
export function deviceRect(frame: Frame, [x, y, width, height]: Vec4, scale: number): Vec4 {
  const left = f(frame.tx + f(frame.sx * (frame.sx >= 0 ? x : f(x + width))));
  const top = f(frame.ty + f(frame.sy * (frame.sy >= 0 ? y : f(y + height))));

  return [f(left * scale), f(top * scale), f(f(Math.abs(frame.sx) * width) * scale), f(f(Math.abs(frame.sy) * height) * scale)];
}

export const sized = ([, , width, height]: Vec4): boolean => width > 0 && height > 0;

/** CSS Backgrounds 3, "overlapping curves": all four shrink by the one factor that lets each pair fit its side. */
export function fitRadii([topLeft, topRight, bottomRight, bottomLeft]: Vec4, width: number, height: number): Vec4 {
  const sides: readonly (readonly [number, number])[] = [
    [width, topLeft + topRight],
    [height, topRight + bottomRight],
    [width, bottomRight + bottomLeft],
    [height, bottomLeft + topLeft],
  ];

  const factor = Math.min(1, ...sides.flatMap(([side, sum]) => (sum > 0 ? [Math.max(0, side) / sum] : [])));

  return [f(topLeft * factor), f(topRight * factor), f(bottomRight * factor), f(bottomLeft * factor)];
}

/** The node's radii in local points, before they are fitted to a box. */
export function cornersOf(node: DumpElement): Vec4 {
  const all = numberOf(node, "radius", 0);

  return [numberOf(node, "radius_top_left", all), numberOf(node, "radius_top_right", all), numberOf(node, "radius_bottom_right", all), numberOf(node, "radius_bottom_left", all)];
}

export function scaled([a, b, c, d]: Vec4, by: number): Vec4 {
  return [f(a * by), f(b * by), f(c * by), f(d * by)];
}

/** A mirrored axis puts each corner's radius on the opposite side. */
export function mirrored(radii: Vec4, frame: Frame): Vec4 {
  const [topLeft, topRight, bottomRight, bottomLeft] = radii;
  const across: Vec4 = frame.sx < 0 ? [topRight, topLeft, bottomLeft, bottomRight] : radii;

  return frame.sy < 0 ? [across[3], across[2], across[1], across[0]] : across;
}

/** CSS Backgrounds 3, box-shadow spread: a sharp corner stays sharp, and a radius smaller than the spread grows by less than it. */
function spreadRadius(radius: number, spread: number): number {
  if (radius <= 0) return 0;

  if (spread <= 0) return Math.max(0, radius + spread);
  const short = radius < spread ? 1 + (radius / spread - 1) ** 3 : 1;

  return radius + spread * short;
}

export function spreadRadii([a, b, c, d]: Vec4, spread: number): Vec4 {
  return [f(spreadRadius(a, spread)), f(spreadRadius(b, spread)), f(spreadRadius(c, spread)), f(spreadRadius(d, spread))];
}

export type Clip = { readonly rect: Vec4; readonly radius: number };

/** The edges of a rectangle: left, top, right, bottom. */
export const edges = ([x, y, width, height]: Vec4): Vec4 => [x, y, f(x + width), f(y + height)];

export function overlaps(a: Vec4, b: Vec4): boolean {
  const [left, top, right, bottom] = edges(a);
  const [otherLeft, otherTop, otherRight, otherBottom] = edges(b);

  return left < otherRight && otherLeft < right && top < otherBottom && otherTop < bottom;
}

/**
 * Nested clips intersect. The radius is that of the clip that supplies an edge of the intersection, the larger when both do
 * (engine/tree/README.md, "Clips, transforms and hit-testing"). Undefined when nothing is left.
 */
export function intersect(outer: Clip | undefined, inner: Clip): Clip | undefined {
  if (outer === undefined) return sized(inner.rect) ? inner : undefined;
  const a = edges(outer.rect);
  const b = edges(inner.rect);
  const both: Vec4 = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const supplies = (own: Vec4) => own.some((edge, at) => edge === both[at]);
  const radius = Math.max(0, ...(supplies(a) ? [outer.radius] : []), ...(supplies(b) ? [inner.radius] : []));
  const rect: Vec4 = [both[0], both[1], f(both[2] - both[0]), f(both[3] - both[1])];

  return sized(rect) ? { rect, radius } : undefined;
}
