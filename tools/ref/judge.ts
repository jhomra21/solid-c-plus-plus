/**
 * One picture of an adapter against the reference's picture of its scene: every pixel counted once by class (design section 6) and
 * once by the kind of the instance that last changed it. A pixel over the cap of its class (the ceiling unless the caller gives
 * the adapter's own), a safe pixel that differs, or a finding of the reference fails the picture.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { encodePng } from "../e2e/png.ts";
import { CEILING, CEILING_CAPS } from "./caps.ts";
import { addHistogram, countDelta, pixelDelta } from "./compare.ts";
import { render } from "./render.ts";

import type { ClassCaps } from "./caps.ts";
import type { Histogram, Picture } from "./compare.ts";
import type { Blend, RefFrame } from "./render.ts";
import type { BoxInstance, RefScene } from "./scene.ts";

/** `single`: changed by exactly one instance; `composite`: by two or more; `clear`: by none. */
export const CLASSES = ["single", "composite", "clear"] as const;

export type PixelClass = (typeof CLASSES)[number];

const BASE_KINDS = ["plain", "gradient", "border", "gradient-border", "shadow", "glyph"];

export const KINDS = [...BASE_KINDS.flatMap((kind) => [kind, `${kind} clipped`]), "clear color"];

export type Group = { pixels: number; maxDelta: number; readonly histogram: Histogram };

export type Tally = { readonly all: Group; readonly classes: ReadonlyMap<string, Group>; readonly kinds: ReadonlyMap<string, Group>; safe: number; differ: number };

const emptyGroup = (): Group => ({ pixels: 0, maxDelta: 0, histogram: [0, 0, 0, 0] });

const groupsOf = (names: readonly string[]) => new Map(names.map((name) => [name, emptyGroup()]));

export function emptyTally(): Tally {
  return { all: emptyGroup(), classes: groupsOf(CLASSES), kinds: groupsOf(KINDS), safe: 0, differ: 0 };
}

function count(group: Group, delta: number): void {
  group.pixels += 1;
  group.maxDelta = Math.max(group.maxDelta, delta);
  countDelta(group.histogram, delta);
}

function addGroup(into: Group, from: Group | undefined): void {
  if (from === undefined) return;
  into.pixels += from.pixels;
  into.maxDelta = Math.max(into.maxDelta, from.maxDelta);
  addHistogram(into.histogram, from.histogram);
}

export function addTally(into: Tally, from: Tally): void {
  addGroup(into.all, from.all);

  for (const [name, group] of into.classes) addGroup(group, from.classes.get(name));

  for (const [name, group] of into.kinds) addGroup(group, from.kinds.get(name));
  into.safe += from.safe;
  into.differ += from.differ;
}

const SHADOW = 1;
const GRADIENT = 2;
const CLIP = 4;

function baseKindOfBox({ flags, border_width: border }: BoxInstance): string {
  if ((flags & SHADOW) !== 0) return "shadow";
  const gradient = (flags & GRADIENT) !== 0;

  if (border > 0) return gradient ? "gradient-border" : "border";

  return gradient ? "gradient" : "plain";
}

/** The kind of the instance that is draw number `draw` of the scene; -1 is no instance. */
export function kindOf(scene: RefScene, draw: number): string {
  const entry = scene.order[draw];

  if (entry === undefined) return "clear color";
  const instance = entry.glyph ? scene.glyphs[entry.index] : scene.rects[entry.index];
  const box = entry.glyph ? undefined : scene.rects[entry.index];
  const kind = box === undefined ? "glyph" : baseKindOfBox(box);

  return (instance?.flags ?? 0) & CLIP ? `${kind} clipped` : kind;
}

function classOf(draws: number): PixelClass {
  if (draws === 0) return "clear";

  return draws === 1 ? "single" : "composite";
}

export type Spot = { readonly x: number; readonly y: number; readonly expected: readonly number[]; readonly actual: readonly number[]; readonly delta: number; readonly safe: boolean; readonly pixelClass: PixelClass; readonly owner: string };

/** The owner of a pixel, with its fields, for a report. */
function ownerText(scene: RefScene, draw: number): string {
  const entry = scene.order[draw];

  if (entry === undefined) return "no instance: the clear color";
  const [kind, instance] = entry.glyph ? ["glyph", scene.glyphs[entry.index]] : ["box", scene.rects[entry.index]];

  return `draw ${draw}, ${kind} ${entry.index} ${JSON.stringify(instance)}`;
}

function spotAt(scene: RefScene, frame: RefFrame, gpu: Picture, at: number | undefined): Spot | undefined {
  if (at === undefined) return undefined;
  const bytes = (rgba: Uint8Array) => [...rgba.subarray(at * 4, at * 4 + 4)];

  return { x: at % scene.width, y: Math.floor(at / scene.width), expected: bytes(frame.rgba), actual: bytes(gpu.rgba), delta: pixelDelta(frame.rgba, at * 4, gpu.rgba, at * 4), safe: frame.safe[at] === 1, pixelClass: classOf(frame.drawsPerPixel[at] ?? 0), owner: ownerText(scene, frame.owner[at] ?? -1) };
}

export type Judged = {
  readonly expected: Picture;
  readonly tally: Tally;
  /** Pixels over the cap of their class. */
  readonly over: number;
  /** The first pixel with the largest delta, the first over its cap and the first safe one that differs. */
  readonly worst: Spot | undefined;
  readonly firstOver: Spot | undefined;
  readonly firstUnsafe: Spot | undefined;
  readonly findings: readonly string[];
  readonly failed: boolean;
  /** The draws that last changed at least one pixel, and the most draws any pixel had. */
  readonly owners: ReadonlySet<number>;
  readonly deepest: number;
  readonly milliseconds: number;
};

type Marks = { over: number; worst: number | undefined; firstOver: number | undefined; firstUnsafe: number | undefined };

function mark(marks: Marks, tally: Tally, at: number, delta: number, safe: boolean, cap: number): void {
  if (delta > tally.all.maxDelta) marks.worst = at;

  if (delta > cap) {
    marks.over += 1;
    marks.firstOver ??= at;
  }

  if (!safe) return;
  tally.safe += 1;

  if (delta === 0) return;
  tally.differ += 1;
  marks.firstUnsafe ??= at;
}

function assertSameSize({ width, height }: RefScene, gpu: Picture): void {
  if (gpu.width !== width || gpu.height !== height || gpu.rgba.length !== width * height * 4) throw new Error(`the picture is ${gpu.width}x${gpu.height} and the scene ${width}x${height}`);
}

export function judge(scene: RefScene, gpu: Picture, blend: Blend, caps: ClassCaps = CEILING_CAPS): Judged {
  const { width, height } = scene;

  assertSameSize(scene, gpu);
  const started = performance.now();
  const frame = render(scene, blend);
  const milliseconds = Math.round(performance.now() - started);
  const tally = emptyTally();
  const marks: Marks = { over: 0, worst: undefined, firstOver: undefined, firstUnsafe: undefined };
  const kinds = scene.order.map((_, draw) => tally.kinds.get(kindOf(scene, draw)) ?? emptyGroup());
  const nobody = tally.kinds.get("clear color") ?? emptyGroup();
  const classes = [0, 1, 2].map((draws) => tally.classes.get(classOf(draws)) ?? emptyGroup());

  for (let at = 0; at < width * height; at += 1) {
    const delta = pixelDelta(frame.rgba, at * 4, gpu.rgba, at * 4);

    const draws = frame.drawsPerPixel[at] ?? 0;

    mark(marks, tally, at, delta, frame.safe[at] === 1, caps[classOf(draws)]);
    count(tally.all, delta);
    count(classes[Math.min(2, draws)] ?? tally.all, delta);
    count(kinds[frame.owner[at] ?? -1] ?? nobody, delta);
  }

  return judged(scene, frame, gpu, tally, marks, milliseconds);
}

function judged(scene: RefScene, frame: RefFrame, gpu: Picture, tally: Tally, marks: Marks, milliseconds: number): Judged {
  const spot = (at: number | undefined) => spotAt(scene, frame, gpu, at);
  const failed = marks.over > 0 || tally.differ > 0 || frame.findings.length > 0;
  const expected = { width: scene.width, height: scene.height, rgba: frame.rgba };

  const owners = new Set(frame.owner);

  owners.delete(-1);
  const deepest = frame.drawsPerPixel.reduce((most, draws) => Math.max(most, draws), 0);

  return { expected, tally, over: marks.over, worst: spot(marks.worst), firstOver: spot(marks.firstOver), firstUnsafe: spot(marks.firstUnsafe), findings: frame.findings, failed, owners, deepest, milliseconds };
}

const bytesText = (bytes: readonly number[]) => bytes.join(",");

function spotText(spot: Spot, why: string): string {
  return `pixel (${spot.x}, ${spot.y}) is ${bytesText(spot.actual)} where the reference has ${bytesText(spot.expected)}, ${why}`;
}

/** What a failed picture says first, and the instance that owns the pixel. */
export type Problem = { readonly line: string; readonly owner: string };

/** One line about why a failed picture failed, the same on every run of the same picture, and the owner of the pixel. */
export function problemOf({ findings, firstOver, firstUnsafe }: Judged, caps: ClassCaps): Problem {
  if (findings.length > 0) return { line: `the reference refuses the scene: ${findings[0] ?? ""}`, owner: "no pixel was compared" };

  if (firstOver !== undefined) return { line: spotText(firstOver, `${firstOver.delta} levels in a ${firstOver.pixelClass} pixel whose cap is ${caps[firstOver.pixelClass]}`), owner: firstOver.owner };

  if (firstUnsafe !== undefined) return { line: spotText(firstUnsafe, `a safe pixel, which must be exact`), owner: firstUnsafe.owner };

  return { line: "", owner: "" };
}

export const otherThan = (blend: Blend): Blend => (blend === "exact" ? "rounded" : "exact");

/** What the way that is not recorded gives on the same pictures, so that a wrong record shows on every run. */
export type Otherwise = { over: number; safeDiffer: number; failed: number };

export function addOtherwise(into: Otherwise, scene: RefScene, gpu: Picture, recorded: Blend): void {
  const { over, tally, failed } = judge(scene, gpu, otherThan(recorded));

  into.over += over;
  into.safeDiffer += tally.differ;
  into.failed += failed ? 1 : 0;
}

export const otherText = (blend: Blend, { over, safeDiffer, failed }: Otherwise, what: string) => `the other way, ${otherThan(blend)}, on the same pictures: ${over} pixels over ${CEILING}, ${safeDiffer} safe pixels that differ, ${failed} ${what} fail`;

export type Kept = { readonly scene: Uint8Array; readonly picture: Picture };

/** Writes what replays a failed picture: its scene file, both pictures and the report, which holds the app's spec when there is one. */
export function keep(folder: string, { scene, picture }: Kept, judged: Judged, report: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "scene.bin"), scene);
  writeFileSync(join(folder, "gpu.rgba"), picture.rgba);
  writeFileSync(join(folder, "gpu.png"), encodePng(picture));
  writeFileSync(join(folder, "ref.png"), encodePng(judged.expected));
  writeFileSync(join(folder, "finding.json"), report);
}

/** What a report says about one failed picture. */
export function failureOf({ over, tally, worst, firstOver, firstUnsafe, findings }: Judged) {
  return { over, safeDiffer: tally.differ, worst, firstOver, firstUnsafe, findings };
}

export const groupText = ({ pixels, maxDelta, histogram }: Group) => `${pixels} pixels, worst ${maxDelta}, at 0, 1, 2, more: ${histogram.join(", ")}`;

export function safeText({ safe, differ, all }: Tally): string {
  return `safe pixels that differ: ${differ} of ${safe} (${((100 * safe) / Math.max(1, all.pixels)).toFixed(2)}% of the pixels are safe)`;
}

export function printTally(tally: Tally): void {
  for (const [name, group] of tally.classes) console.log(`  class ${name}: ${groupText(group)}`);

  for (const [name, group] of tally.kinds) {
    if (group.pixels > 0) console.log(`  kind ${name}: ${groupText(group)}`);
  }
}

/** The tally as a report's fields. */
export function tallyJson({ all, classes, kinds, safe, differ }: Tally) {
  return { pixels: all.pixels, maxDelta: all.maxDelta, histogram: all.histogram, classes: Object.fromEntries(classes), kinds: Object.fromEntries(kinds), safe, safeDiffer: differ, safeShare: safe / Math.max(1, all.pixels) };
}
