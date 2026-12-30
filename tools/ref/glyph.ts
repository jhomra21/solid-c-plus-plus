/**
 * What one glyph instance puts on one pixel before blending (plans/cpu-reference-renderer-design.md sections 3.5 and 3.6, and D-51):
 * one atlas texel per pixel, never filtered, tinted, then opacity and clip. Written from those sections, never from the shader.
 */
import { badClip, CLIP_FLAG, clipCoverage, clipFields, notFinite, premultiply, scale, unit } from "./box.ts";

import type { Sample } from "./box.ts";
import type { GlyphInstance, RefScene } from "./scene.ts";

/** `uv` in texels: the first texel and the extent, negative on a mirrored axis. Rounded, since float32 uv times the side need not be whole. */
function texelsOf({ uv }: GlyphInstance, side: number) {
  const [x, y, across, down] = uv;

  return { x: Math.round(x * side), y: Math.round(y * side), across: Math.round(across * side), down: Math.round(down * side) };
}

/** One axis: `first` is the texel of uv's own corner, which on a mirrored axis is one past the glyph's last texel. */
const lowest = (first: number, extent: number) => first + Math.min(extent, 0);

/** The texel of pixel `i` of a glyph: from the low end unmirrored, from the high end mirrored (D-51). */
function texel(first: number, extent: number, i: number): number {
  const count = Math.abs(extent);

  return lowest(first, extent) + (extent < 0 ? count - 1 - i : i);
}

const inside = (first: number, extent: number, side: number) => lowest(first, extent) >= 0 && lowest(first, extent) + Math.abs(extent) <= side;

/** The preconditions under which a pixel reads exactly one texel of this glyph; paint guarantees them. */
function badPlacement(glyph: GlyphInstance, side: number): string | undefined {
  const [left, top, width, height] = glyph.rect;

  if (!Number.isInteger(left) || !Number.isInteger(top)) return "rect is not on whole pixels";

  if (width <= 0 || height <= 0) return "rect has no size";
  const { x, y, across, down } = texelsOf(glyph, side);

  if (Math.abs(across) !== width || Math.abs(down) !== height) return `rect is ${width} by ${height} and uv names ${Math.abs(across)} by ${Math.abs(down)} texels`;

  return inside(x, across, side) && inside(y, down, side) ? undefined : "uv is outside the atlas";
}

/** Why the glyph cannot be judged, when it cannot. */
export function glyphRefusal(glyph: GlyphInstance, side: number): string | undefined {
  const broken = notFinite([["rect", glyph.rect], ["uv", glyph.uv], ["opacity", [glyph.opacity]], ...clipFields(glyph)]);

  if (broken !== undefined) return broken;

  if ((glyph.flags & ~CLIP_FLAG) !== 0) return `flags ${glyph.flags} is not a glyph's`;

  return badClip(glyph) ?? badPlacement(glyph, side);
}

/** The source of the blend at the pixel center (px, py), which must lie in the rect of a glyph that was not refused. */
export function glyphSample(glyph: GlyphInstance, atlas: RefScene["atlas"], px: number, py: number): Sample {
  const { x, y, across, down } = texelsOf(glyph, atlas.side);
  const column = texel(x, across, Math.floor(px - glyph.rect[0]));
  const row = texel(y, down, Math.floor(py - glyph.rect[1]));
  const byte = atlas.pixels[row * atlas.side + column] ?? 0;
  const clip = clipCoverage(glyph, px, py);
  const [r, g, b, a] = scale(premultiply(glyph.color), (byte / 255) * glyph.opacity * clip.value);

  return { color: [unit(r), unit(g), unit(b), unit(a)], exact: (byte === 0 || byte === 255) && clip.exact };
}
