import { readFileSync } from "node:fs";
import { join } from "node:path";

import { keyName } from "./adapter.ts";

import type { AdapterKey } from "./adapter.ts";

/** No cap may be above this (D-64). An adapter that measures more is a question for the owner, not a larger number. */
export const CEILING = 2;

export const CAPS_FILE = join("tools", "ref", "caps.json");

export type Cap = { readonly cap: number; /** False when no row names the adapter and the ceiling stands in. */ readonly measured: boolean };

/**
 * What one class of pixels measured against the CPU reference renderer (tools/ref/README.md). A class that measured over the
 * ceiling has no cap: it is a question for the owner (D-64), never a larger number.
 */
type ClassCap = { readonly cap: number | null; readonly worst: number; readonly histogram: readonly number[] };

type Reference = { readonly date: string; readonly pictures: number; readonly safeDiffer: number; readonly single: ClassCap | undefined; readonly composite: ClassCap | undefined; readonly clear: ClassCap | undefined };

type Row = { readonly backend: string; readonly kind: string; readonly vendor: string; readonly cap: number; readonly reference?: Reference };

export type Caps = ReadonlyMap<string, number>;

/** The backends whose adapters have been measured against the reference, so a row of theirs must say what it measured. */
const NEEDS_REFERENCE: ReadonlySet<string> = new Set(["d3d11", "d3d12"]);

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

function checkReference(name: string, reference: Reference): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(reference.date)) throw new Error(`the reference entry of ${name} has no date`);

  if (!wholeFrom(reference.pictures, 1)) throw new Error(`the reference entry of ${name} has no picture count`);

  if (!wholeFrom(reference.safeDiffer, 0)) throw new Error(`the reference entry of ${name} has no count of safe pixels that differ`);
  checkClass(`${name} single`, reference.single);
  checkClass(`${name} composite`, reference.composite);
  checkClass(`${name} clear`, reference.clear);
}

function checkReferences(rows: readonly Row[]): void {
  for (const row of rows) {
    const name = keyName({ backend: row.backend, kind: row.kind, vendor: Number(row.vendor) });

    if (row.reference !== undefined) checkReference(name, row.reference);
    else if (NEEDS_REFERENCE.has(row.backend)) throw new Error(`${name} has no reference entry`);
  }
}

export function parseCaps(text: string): Caps {
  // SAFETY: the shape of caps.json; the values the checks read are validated below.
  const file = JSON.parse(text) as { readonly rows: readonly Row[] };
  const caps = new Map<string, number>();

  for (const row of file.rows) {
    const name = keyName({ backend: row.backend, kind: row.kind, vendor: Number(row.vendor) });

    if (!Number.isInteger(row.cap) || row.cap < 0 || row.cap > CEILING) throw new Error(`the cap of ${name} is ${String(row.cap)}; a cap is a whole number from 0 to ${String(CEILING)}`);

    if (caps.has(name)) throw new Error(`two rows name ${name}`);
    caps.set(name, row.cap);
  }

  checkReferences(file.rows);

  return caps;
}

let checkedIn: Caps | undefined;

export function capFor(key: AdapterKey, caps?: Caps): Cap {
  const cap = (caps ?? (checkedIn ??= parseCaps(readFileSync(CAPS_FILE, "utf8")))).get(keyName(key));

  return cap === undefined ? { cap: CEILING, measured: false } : { cap, measured: true };
}
