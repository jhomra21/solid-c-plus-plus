import { readFileSync } from "node:fs";
import { join } from "node:path";

import { keyName } from "./adapter.ts";

import type { AdapterKey } from "./adapter.ts";

/** No cap may be above this (D-64). An adapter that measures more is a question for the owner, not a larger number. */
export const CEILING = 2;

export const CAPS_FILE = join("tools", "ref", "caps.json");

export type Cap = { readonly cap: number; /** False when no row names the adapter and the ceiling stands in. */ readonly measured: boolean };

type Row = { readonly backend: string; readonly kind: string; readonly vendor: string; readonly cap: number };

export type Caps = ReadonlyMap<string, number>;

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

  return caps;
}

let checkedIn: Caps | undefined;

export function capFor(key: AdapterKey, caps?: Caps): Cap {
  const cap = (caps ?? (checkedIn ??= parseCaps(readFileSync(CAPS_FILE, "utf8")))).get(keyName(key));

  return cap === undefined ? { cap: CEILING, measured: false } : { cap, measured: true };
}
