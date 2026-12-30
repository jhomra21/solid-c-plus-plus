/** Small scenes written by hand for the reference's own cases, in device pixels. */
import type { BoxInstance, GlyphInstance, RefScene, Vec4 } from "./scene.ts";

export const BLACK: Vec4 = [0, 0, 0, 255];
export const WHITE: Vec4 = [255, 255, 255, 255];
export const RED: Vec4 = [255, 0, 0, 255];
export const GREEN: Vec4 = [0, 255, 0, 255];
export const BLUE: Vec4 = [0, 0, 255, 255];

export const SHADOW = 1;
export const GRADIENT = 2;
export const CLIP = 4;

const NONE: Vec4 = [0, 0, 0, 0];

export function box(rect: Vec4, fill: Vec4, more: Partial<BoxInstance> = {}): BoxInstance {
  return { rect, radii: NONE, gradient: NONE, clip: NONE, fill, fill_to: NONE, border_color: NONE, border_width: 0, opacity: 1, blur: 0, clip_radius: 0, flags: 0, ...more };
}

/** A glyph that reads `uv` of the atlas, white unless said otherwise. */
export function glyph(rect: Vec4, uv: Vec4, more: Partial<GlyphInstance> = {}): GlyphInstance {
  return { rect, uv, clip: NONE, color: WHITE, opacity: 1, clip_radius: 0, flags: 0, ...more };
}

export type Canvas = { readonly width: number; readonly height: number; readonly clear?: readonly [number, number, number] };

export type Atlas = RefScene["atlas"];

const NO_ATLAS: Atlas = { side: 0, version: 0, pixels: new Uint8Array() };

/** An atlas of one byte, with each block's rows written from the texel (x, y). */
export function atlasOf(side: number, fill: number, ...blocks: readonly { readonly x: number; readonly y: number; readonly rows: readonly (readonly number[])[] }[]): Atlas {
  const pixels = new Uint8Array(side * side).fill(fill);

  for (const { x, y, rows } of blocks) {
    for (const [row, bytes] of rows.entries()) pixels.set(bytes, (y + row) * side + x);
  }

  return { side, version: 1, pixels };
}

/** The instances are drawn in the order given. */
export function sceneOf({ width, height, clear = [0, 0, 0] }: Canvas, instances: readonly (BoxInstance | GlyphInstance)[], atlas: Atlas = NO_ATLAS): RefScene {
  const rects: BoxInstance[] = [];
  const glyphs: GlyphInstance[] = [];
  const order = instances.map((instance) => ("uv" in instance ? { glyph: true, index: glyphs.push(instance) - 1 } : { glyph: false, index: rects.push(instance) - 1 }));

  return { width, height, clear, scale: 1, rects, glyphs, order, atlas };
}

export function pixelOf(picture: { readonly rgba: Uint8Array }, width: number, x: number, y: number): number[] {
  const at = (y * width + x) * 4;

  return [...picture.rgba.subarray(at, at + 4)];
}
