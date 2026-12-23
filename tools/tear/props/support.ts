import { collect, property } from "@anomaly/tear/pbt";

import type { Property } from "@anomaly/tear/pbt";

import { editLabels } from "../gen/edits.ts";
import { printApp } from "../gen/print-app.ts";
import { labelsOf } from "../gen/spec.ts";
import { sidesAvailable } from "../hosts/observe.ts";

import type { AppSpec } from "../gen/spec.ts";
import type { Gen } from "@anomaly/tear/pbt";

/**
 * What the T2 rule files share: the seed, the budget of a case, the failure text and the coverage shares. A failure's first line is
 * the rule's name (tools/tear/run.ts reads it), then the shrunk app, printed with its edits.
 */

export const SEED = 1n;

/**
 * The time one rule may take. The nightly profile runs 1,000 cases a rule, and the pixel rule takes about 235 ms a snapshot on the
 * software adapter of a hosted Windows runner (the first nightly run stopped at 900 s with "scx-app ended (code null)": the kill of
 * this limit, not a crash), so it gets an hour; a commit's run is far below 900 s.
 */
export const TIMEOUT_MS = Bun.env["PBT_PROFILE"] === "nightly" ? 3_600_000 : 900_000;

/** Whether this machine has a native build: the rules of layout, hits and pixels read the native hosts only, and a job with none (ubuntu) skips them, as the plant run skips their plants. */
export const NATIVE_HERE = sidesAvailable().native.length > 0;

export const ONE_NODE: AppSpec = { nodes: [{ parent: -1, kind: "View", style: [] }] };

/** What a failure of a rule says first (the rule's name), then the shrunk app, as the plant run prints it. */
export function failure(rule: string, spec: AppSpec, what: string): Error {
  const edits = spec.edits?.length ?? 0;

  return new Error(`${rule}: ${what}\nnodes: ${spec.nodes.length}\nedits: ${edits}\nspec-json: ${JSON.stringify(spec)}\napp.tsx:\n${printApp(spec)}`);
}

/** The shares each rule requires of its generated apps (percent of the cases). */
export type Shares = readonly (readonly [string, number])[];

/**
 * What the cases of a file showed. The runner's own coverage check (.cover) keeps drawing cases until a share is proven, which is
 * more than 100 cases whatever the share, and a case here costs a process or three; so the cases are the 25 of the seed and the shares
 * are checked on them, after the last case, by assertShares().
 */
export type Tally = { readonly shares: Shares; cases: number; readonly hits: Map<string, number> };

export function tallyOf(shares: Shares): Tally {
  return { shares, cases: 0, hits: new Map() };
}

/** Fails when a share was not met by the cases that ran (nothing to say with fewer than 20, as when one rule is run alone). */
export function assertShares(name: string, tally: Tally): void {
  const rows = tally.shares.map(([label, share]) => {
    const hits = tally.hits.get(label) ?? 0;

    return { label, share, hits, percent: (100 * hits) / Math.max(1, tally.cases) };
  });

  console.log(name + " shares of " + String(tally.cases) + " cases: " + rows.map((row) => row.label + " " + row.percent.toFixed(0) + "% (needs " + String(row.share) + "%)").join(", "));

  if (tally.cases < 20) return;
  const missed = rows.filter((row) => row.percent < row.share);

  if (missed.length > 0) throw new Error(name + ": coverage not met: " + missed.map((row) => row.label + " " + row.percent.toFixed(0) + "% of " + String(tally.cases) + " cases, needs " + String(row.share) + "%").join("; "));
}

/** A rule over apps: every case's labels are collected and counted, then the check runs. */
export function over(apps: Gen<AppSpec>, tally: Tally, check: (spec: AppSpec) => Promise<void>, extra: (spec: AppSpec) => readonly string[] = () => [], example: AppSpec | null = ONE_NODE, pins: readonly AppSpec[] = []): Property<[AppSpec], Promise<void>> {
  const base = property(apps, async (spec) => {
    tally.cases += 1;

    for (const label of [...labelsOf(spec), ...editLabels(spec), ...extra(spec)]) {
      collect(label);
      tally.hits.set(label, (tally.hits.get(label) ?? 0) + 1);
    }

    await check(spec);
  });

  let result = example === null ? base : base.example([example]);

  for (const pin of pins) result = result.example([pin]);

  return result;
}
