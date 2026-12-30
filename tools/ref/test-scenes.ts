/** Small scenes written by hand for the reference's own cases, in device pixels. */
import type { BoxInstance, RefScene, Vec4 } from "./scene.ts";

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

export type Canvas = { readonly width: number; readonly height: number; readonly clear?: readonly [number, number, number] };

export function sceneOf({ width, height, clear = [0, 0, 0] }: Canvas, rects: readonly BoxInstance[]): RefScene {
  return { width, height, clear, scale: 1, rects, glyphs: [], order: rects.map((_, index) => ({ glyph: false, index })), atlas: { side: 0, version: 0, pixels: new Uint8Array() } };
}

export function pixelOf(picture: { readonly rgba: Uint8Array }, width: number, x: number, y: number): number[] {
  const at = (y * width + x) * 4;

  return [...picture.rgba.subarray(at, at + 4)];
}
