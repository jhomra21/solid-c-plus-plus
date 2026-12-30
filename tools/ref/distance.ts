/**
 * The signed distance to a rounded box and the coverage of its edge (plans/cpu-reference-renderer-design.md section 3.2). Written
 * from that section, never from the shader. Positions are device pixels.
 */
import type { Vec4 } from "./scene.ts";

/** Radii go top left, top right, bottom right, bottom left: the quadrant of the point from the box's center picks one. */
function cornerRadius(radii: Vec4, qx: number, qy: number): number {
  if (qy < 0) return qx < 0 ? radii[0] : radii[1];

  return qx < 0 ? radii[3] : radii[2];
}

/** Negative inside. The radius is limited to half the smaller side. */
export function roundedDistance([x, y, width, height]: Vec4, radii: Vec4, px: number, py: number): number {
  const hx = width / 2;
  const hy = height / 2;
  const qx = px - (x + hx);
  const qy = py - (y + hy);
  const radius = Math.min(cornerRadius(radii, qx, qy), hx, hy);
  const ax = Math.abs(qx);
  const ay = Math.abs(qy);

  // In the corner's square, and past it, the outline is the corner's circle; elsewhere it is the nearest straight side.
  if (ax > hx - radius && ay > hy - radius) return Math.hypot(ax - (hx - radius), ay - (hy - radius)) - radius;

  return Math.max(ax - hx, ay - hy);
}

/** A one-pixel linear ramp centered on the edge. */
export function edgeCoverage(distance: number): number {
  return Math.min(1, Math.max(0, 0.5 - distance));
}
