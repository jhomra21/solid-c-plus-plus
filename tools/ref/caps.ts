import { readFileSync } from "node:fs";
import { join } from "node:path";

import { keyName } from "./adapter.ts";
import { BLENDS } from "./render.ts";

import type { AdapterKey } from "./adapter.ts";
import type { Blend } from "./render.ts";

/** No cap may be above this (D-64). An adapter that measures more is a question for the owner, not a larger number. */
export const CEILING = 2;

export const CAPS_FILE = join("tools", "ref", "caps.json");

export type Cap = { readonly cap: number; /** False when no row names the adapter and the ceiling stands in. */ readonly measured: boolean };

/**
 * What one class of pixels measured against the CPU reference renderer (tools/ref/README.md). A class that measured over the
 * ceiling has no cap: it is a question for the owner (D-64), never a larger number.
 */
type ClassCap = { readonly cap: number | null; readonly worst: number; readonly histogram: readonly number[] };

/** What the way of blending that is not the adapter's gave on the same pictures: pixels over the ceiling, safe pixels that differ. */
type OtherBlend = { readonly over: number; readonly safeDiffer: number };

type Reference = { readonly date: string; readonly pictures: number; readonly blend: Blend; readonly safeDiffer: number; readonly single: ClassCap | undefined; readonly composite: ClassCap | undefined; readonly clear: ClassCap | undefined; readonly otherBlend: OtherBlend | undefined };

type Row = { readonly backend: string; readonly kind: string; readonly vendor: string; readonly cap: number; readonly reference?: Reference };

/** The largest delta a pixel of each class may have against the reference (tools/ref/judge.ts). */
export type ClassCaps = { readonly single: number; readonly composite: number; readonly clear: number };

export const CEILING_CAPS: ClassCaps = { single: CEILING, composite: CEILING, clear: CEILING };

type Entry = { readonly cap: number; readonly blend: Blend | undefined; readonly classes: ClassCaps | undefined };

export type Caps = ReadonlyMap<string, Entry>;

export type Way = { readonly blend: Blend; /** False when the file records no way for the adapter and `exact` stands in. */ readonly recorded: boolean };

/** The backends whose adapters have been measured against the reference, so a row of theirs must say what it measured. */
const NEEDS_REFERENCE: ReadonlySet<string> = new Set(["d3d11", "d3d12", "metal"]);

const wholeFrom = (value: number, least: number) => Number.isInteger(value) && value >= least;

/** Whether `worst` can be the largest delta of the histogram, whose last bin is "more than the ceiling". */
function worstFits(worst: number, histogram: readonly number[]): boolean {
  const last = Math.max(0, histogram.findLastIndex((pixels) => pixels > 0));

  return last > CEILING ? wholeFrom(worst, last) : worst === last;
}

function checkClass(name: string, entry: ClassCap | undefined): void {
  if (entry === undefined) throw new Error(`${name} is missing`);
  const { cap, worst, histogram } = entry;

  if (cap !== null && (!wholeFrom(cap, 0) || cap > CEILING)) throw new Error(`the reference cap of ${name} is ${String(cap)}; a cap is a whole number from 0 to ${String(CEILING)}`);

  if (histogram.length !== 4 || !histogram.every((pixels) => wholeFrom(pixels, 0))) throw new Error(`the histogram of ${name} is not the pixels at 0, 1, 2 and more`);

  if (!worstFits(worst, histogram) || cap !== (worst > CEILING ? null : worst)) throw new Error(`the reference cap of ${name} is ${String(cap)} and its worst ${String(worst)}; both are the largest delta of the histogram, and over ${String(CEILING)} there is no cap`);
}

/** The recorded way must not have measured worse than the other: more pixels over the ceiling, or as many and more safe ones that differ. */
function checkWay(name: string, { blend, safeDiffer, single, composite, clear, otherBlend }: Reference): void {
  if (!BLENDS.includes(blend)) throw new Error(`the blend of ${name} is ${String(blend)}, which is neither exact nor rounded`);

  if (otherBlend === undefined || !wholeFrom(otherBlend.over, 0) || !wholeFrom(otherBlend.safeDiffer, 0)) throw new Error(`the reference entry of ${name} has no numbers of the other way of blending`);
  const over = [single, composite, clear].reduce((sum, entry) => sum + (entry?.histogram[3] ?? 0), 0);

  if (over > otherBlend.over || (over === otherBlend.over && safeDiffer > otherBlend.safeDiffer)) throw new Error(`the blend of ${name} is ${blend}, and the other way measured better: ${String(over)} pixels over and ${String(safeDiffer)} safe ones that differ, against ${String(otherBlend.over)} and ${String(otherBlend.safeDiffer)}`);
}

function checkReference(name: string, reference: Reference): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(reference.date)) throw new Error(`the reference entry of ${name} has no date`);

  if (!wholeFrom(reference.pictures, 1)) throw new Error(`the reference entry of ${name} has no picture count`);

  if (!wholeFrom(reference.safeDiffer, 0)) throw new Error(`the reference entry of ${name} has no count of safe pixels that differ`);
  checkClass(`${name} single`, reference.single);
  checkClass(`${name} composite`, reference.composite);
  checkClass(`${name} clear`, reference.clear);
  checkWay(name, reference);
}

function checkReferences(rows: readonly Row[]): void {
  for (const row of rows) {
    const name = keyName({ backend: row.backend, kind: row.kind, vendor: Number(row.vendor) });

    if (row.reference !== undefined) checkReference(name, row.reference);
    else if (NEEDS_REFERENCE.has(row.backend)) throw new Error(`${name} has no reference entry`);
  }
}

/** A class with no cap measured over the ceiling: it is held to the ceiling until the owner answers. */
function classesOf(reference: Reference | undefined): ClassCaps | undefined {
  if (reference === undefined) return undefined;

  return { single: reference.single?.cap ?? CEILING, composite: reference.composite?.cap ?? CEILING, clear: reference.clear?.cap ?? CEILING };
}

export function parseCaps(text: string): Caps {
  // SAFETY: the shape of caps.json; the values the checks read are validated below.
  const file = JSON.parse(text) as { readonly rows: readonly Row[] };
  const caps = new Map<string, Entry>();

  for (const row of file.rows) {
    const name = keyName({ backend: row.backend, kind: row.kind, vendor: Number(row.vendor) });

    if (!Number.isInteger(row.cap) || row.cap < 0 || row.cap > CEILING) throw new Error(`the cap of ${name} is ${String(row.cap)}; a cap is a whole number from 0 to ${String(CEILING)}`);

    if (caps.has(name)) throw new Error(`two rows name ${name}`);
    caps.set(name, { cap: row.cap, blend: row.reference?.blend, classes: classesOf(row.reference) });
  }

  checkReferences(file.rows);

  return caps;
}

let checkedIn: Caps | undefined;

const rowFor = (key: AdapterKey, caps: Caps | undefined) => (caps ?? (checkedIn ??= parseCaps(readFileSync(CAPS_FILE, "utf8")))).get(keyName(key));

export function capFor(key: AdapterKey, caps?: Caps): Cap {
  const cap = rowFor(key, caps)?.cap;

  return cap === undefined ? { cap: CEILING, measured: false } : { cap, measured: true };
}

/** The caps of the classes recorded for the adapter against the reference; without a record, the ceiling for each. */
export function classCapsFor(key: AdapterKey, caps?: Caps): { readonly caps: ClassCaps; readonly recorded: boolean } {
  const classes = rowFor(key, caps)?.classes;

  return classes === undefined ? { caps: CEILING_CAPS, recorded: false } : { caps: classes, recorded: true };
}

/** How the reference must blend to be compared with this adapter's pictures. */
export function blendFor(key: AdapterKey, caps?: Caps): Way {
  const blend = rowFor(key, caps)?.blend;

  return blend === undefined ? { blend: "exact", recorded: false } : { blend, recorded: true };
}

export function wayText(key: AdapterKey, { blend, recorded }: Way): string {
  return recorded ? `blending: ${blend}, recorded for ${keyName(key)} in tools/ref/caps.json` : `blending: ${blend}, not measured: tools/ref/caps.json records no way for ${keyName(key)}`;
}
