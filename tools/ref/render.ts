/**
 * The CPU reference renderer (D-64): what every pixel of a scene's picture must be, from the draw instances alone
 * (plans/cpu-reference-renderer-design.md sections 3.1 and 3.8, and the safe pixels of section 6). Written from the design, never from
 * the shader. What it cannot judge is a finding, and a finding is never a pass.
 */
import { badClip, boxSample, clipFields, GRADIENT_FLAG, notFinite, SHADOW_FLAG } from "./box.ts";
import { glyphRefusal, glyphSample } from "./glyph.ts";

import type { Sample } from "./box.ts";
import type { BoxInstance, GlyphInstance, RefScene, Vec4 } from "./scene.ts";

/** How an adapter blends into an 8-bit target (section 3.8): the source kept exact, or first rounded to bytes. */
export const BLENDS = ["exact", "rounded"] as const;

export type Blend = (typeof BLENDS)[number];

export type RefFrame = {
  readonly rgba: Uint8Array;
  /** Per pixel, the index in `order` of the last instance that changed it, or -1. */
  readonly owner: Int32Array;
  /** How many instances changed the pixel, up to 255. */
  readonly drawsPerPixel: Uint8Array;
  /** 1 when the pixel must match exactly. */
  readonly safe: Uint8Array;
  readonly findings: readonly string[];
};

/** A value in levels this close to the middle between two bytes may be rounded either way by a driver (section 6). */
const MARGIN = 0.25;

function byteOf(value: number): number {
  return Math.min(255, Math.max(0, Math.floor(255 * value + 0.5)));
}

function clearOfBoundary(value: number): boolean {
  const levels = 255 * value;

  return Math.abs(levels - Math.floor(levels) - 0.5) >= MARGIN;
}

/** The fields the box's flags make the reference read, by name. */
function readFields(box: BoxInstance): (readonly [string, readonly number[]])[] {
  const shadow = (box.flags & SHADOW_FLAG) !== 0;
  const fields: (readonly [string, readonly number[]])[] = [["rect", box.rect], ["radii", box.radii], ["opacity", [box.opacity]]];

  if (shadow) fields.push(["blur", [box.blur]]);
  else fields.push(["border_width", [box.border_width]]);

  if (!shadow && (box.flags & GRADIENT_FLAG) !== 0) fields.push(["gradient", box.gradient]);

  return [...fields, ...clipFields(box)];
}

/** Sizes paint never emits and the formulas do not define. */
function badSize(box: BoxInstance): string | undefined {
  if (box.rect[2] <= 0 || box.rect[3] <= 0) return "rect has no size";

  return Math.min(...box.radii) < 0 ? "radii is negative" : badClip(box);
}

const boxRefusal = (box: BoxInstance) => notFinite(readFields(box)) ?? badSize(box);

type Span = { readonly first: number; readonly last: number };

/** The pixels of one axis whose centers lie in [from, to] and inside the viewport. */
function span(from: number, to: number, size: number): Span {
  return { first: Math.max(0, Math.ceil(from - 0.5)), last: Math.min(size - 1, Math.floor(to - 0.5)) };
}

/** The box grown by a pixel on every side; a shadow's by three sigma more. */
function quadOf({ rect, blur, flags }: BoxInstance): Vec4 {
  const grown = 1 + ((flags & SHADOW_FLAG) === 0 ? 0 : 3 * Math.max(blur, 0));

  return [rect[0] - grown, rect[1] - grown, rect[0] + rect[2] + grown, rect[1] + rect[3] + grown];
}

type Canvas = { readonly width: number; readonly height: number; readonly way: Blend; readonly rgba: Uint8Array; readonly owner: Int32Array; readonly draws: Uint8Array; readonly safe: Uint8Array };

function canvasOf({ width, height, clear }: RefScene, way: Blend): Canvas {
  const count = width * height;
  const pixel = [byteOf(clear[0]), byteOf(clear[1]), byteOf(clear[2]), 255];
  const rgba = new Uint8Array(count * 4);

  for (let at = 0; at < rgba.length; at += 4) rgba.set(pixel, at);

  return { width, height, way, rgba, owner: new Int32Array(count).fill(-1), draws: new Uint8Array(count), safe: new Uint8Array(count).fill(clear.every(clearOfBoundary) ? 1 : 0) };
}

type Blended = { readonly changed: boolean; readonly safe: boolean; /** The largest change of a channel in levels, before rounding. */ readonly stake: number };

type Source = { readonly color: Vec4; /** False when a driver's rounding of the source itself could go either way. */ readonly clear: boolean };

/** The source as the blend reads it. */
function sourceOf(color: Vec4, way: Blend): Source {
  if (way === "exact") return { color, clear: true };
  const [r, g, b, a] = color;

  return { color: [byteOf(r) / 255, byteOf(g) / 255, byteOf(b) / 255, byteOf(a) / 255], clear: color.every(clearOfBoundary) };
}

/** Source over the stored bytes, rounded to bytes again: what an 8-bit target does after every instance. */
function blendInto(rgba: Uint8Array, at: number, { color, clear }: Source): Blended {
  const keep = 1 - color[3];
  let changed = false;
  let safe = clear;
  let stake = 0;

  for (let channel = 0; channel < 4; channel += 1) {
    const before = rgba[at + channel] ?? 0;
    const value = (color[channel] ?? 0) + (before / 255) * keep;
    const after = byteOf(value);

    changed ||= after !== before;
    safe &&= clearOfBoundary(value);
    stake = Math.max(stake, Math.abs(255 * value - before));
    rgba[at + channel] = after;
  }

  return { changed, safe, stake };
}

function record(canvas: Canvas, pixel: number, draw: number, sample: Sample, blended: Blended): void {
  if (!sample.exact || !blended.safe) canvas.safe[pixel] = 0;

  if (!blended.changed) return;
  canvas.owner[pixel] = draw;
  canvas.draws[pixel] = Math.min(255, (canvas.draws[pixel] ?? 0) + 1);
}

type Tie = { readonly x: number; readonly y: number; readonly stake: number };

/**
 * Draws the pixels whose centers lie in the quad [left, top, right, bottom]. Returns the first pixel whose center is exactly on the
 * quad's edge and has half a level or more at stake: whether the GPU draws it depends on its tie rule. Under half a level the byte
 * stays as it is either way.
 */
function fill(canvas: Canvas, [left, top, right, bottom]: Vec4, draw: number, sampleAt: (px: number, py: number) => Sample): Tie | undefined {
  const columns = span(left, right, canvas.width);
  const rows = span(top, bottom, canvas.height);
  let tie: Tie | undefined;

  for (let y = rows.first; y <= rows.last; y += 1) {
    for (let x = columns.first; x <= columns.last; x += 1) {
      const pixel = y * canvas.width + x;
      const sample = sampleAt(x + 0.5, y + 0.5);
      const blended = blendInto(canvas.rgba, pixel * 4, sourceOf(sample.color, canvas.way));
      const onEdge = x + 0.5 === left || x + 0.5 === right || y + 0.5 === top || y + 0.5 === bottom;

      if (onEdge && blended.stake >= 0.5) tie ??= { x, y, stake: blended.stake };
      record(canvas, pixel, draw, sample, blended);
    }
  }

  return tie;
}

/** Judges and draws the box that is draw number `draw`; the text is what was wrong with it. */
function addBox(canvas: Canvas, box: BoxInstance, draw: number): string | undefined {
  const refused = boxRefusal(box);

  if (refused !== undefined) return refused;
  const tie = fill(canvas, quadOf(box), draw, (px, py) => boxSample(box, px, py));

  return tie === undefined ? undefined : `a pixel center lies on its quad edge at (${tie.x}, ${tie.y}) with ${tie.stake.toFixed(2)} levels at stake`;
}

/**
 * The same for a glyph, whose quad is its rect. Its corner and size are whole pixels, so no pixel center is on an edge.
 */
function addGlyph(canvas: Canvas, glyph: GlyphInstance, atlas: RefScene["atlas"], draw: number): string | undefined {
  const refused = glyphRefusal(glyph, atlas.side);

  if (refused !== undefined) return refused;
  const [x, y, width, height] = glyph.rect;

  fill(canvas, [x, y, x + width, y + height], draw, (px, py) => glyphSample(glyph, atlas, px, py));

  return undefined;
}

function frameFindings({ clear, scale }: RefScene): string[] {
  const findings: string[] = [];

  if (!clear.every((value) => Number.isFinite(value))) findings.push("the clear color is not finite");

  if (!Number.isFinite(scale)) findings.push("the scale is not finite");

  return findings;
}

function addBoxAt(canvas: Canvas, { rects }: RefScene, index: number, draw: number): string | undefined {
  const box = rects[index];

  return box === undefined ? undefined : addBox(canvas, box, draw);
}

function addGlyphAt(canvas: Canvas, { glyphs, atlas }: RefScene, index: number, draw: number): string | undefined {
  const glyph = glyphs[index];

  return glyph === undefined ? undefined : addGlyph(canvas, glyph, atlas, draw);
}

export function render(scene: RefScene, blend: Blend = "exact"): RefFrame {
  const canvas = canvasOf(scene, blend);
  const findings = frameFindings(scene);

  for (const [draw, { glyph, index }] of scene.order.entries()) {
    const add = glyph ? addGlyphAt : addBoxAt;
    const wrong = add(canvas, scene, index, draw);

    if (wrong !== undefined) findings.push(`${glyph ? "glyph" : "box"} ${index}: ${wrong}`);
  }

  return { rgba: canvas.rgba, owner: canvas.owner, drawsPerPixel: canvas.draws, safe: canvas.safe, findings };
}
