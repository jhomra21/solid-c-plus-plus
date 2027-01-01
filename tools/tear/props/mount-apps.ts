/**
 * What the rules over mounted apps share (mount.prop.test.ts and replay.prop.test.ts): the profile, the coverage shares, the
 * sides of this machine and the failure text. The two files are apart so that their slow rules run side by side (D-63, T5).
 */
import { collect, property, registerProfile } from "@anomaly/tear/pbt";

import type { Property } from "@anomaly/tear/pbt";

import { appGen } from "../gen/app.ts";
import { printApp } from "../gen/print-app.ts";
import { labelsOf } from "../gen/spec.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { sidesAvailable } from "../hosts/observe.ts";

import type { AppSpec } from "../gen/spec.ts";
import type { Side } from "../hosts/observe.ts";

export const SEED = 1n;
export const TIMEOUT_MS = 900_000;

/** The pr profile (100 cases) with room to generate: a case starts a host or two, and the default 30 s budget is for pure generators. */
registerProfile("mount", { totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

/** Shares each rule requires of its generated apps; the 100 cases of a commit run draw far more than this. */
const SHARES: readonly (readonly [string, number])[] = [
  ["depth:3+", 25],
  ["key:collision", 20],
  ["style:clip", 20],
  ["style:transform", 20],
  ["style:absolute", 20],
  ["primitive:View", 50],
  ["primitive:Text", 40],
  ["primitive:Pressable", 40],
  ["primitive:TextInput", 20],
  ["text:empty", 5],
  ["text:one-char", 5],
  ["text:long", 3],
  ["text:spaces", 5],
  ["text:non-latin", 5],
  ["text:combining", 5],
  ["text:emoji", 5],
  ["text:lone-surrogate", 3],
  ["text:nul", 3],
];

export const AVAILABLE = sidesAvailable();

/** One line per run: which sides the rules ran on, so a job with no native build says so ([native-reported]). */
console.log(`mount and replay rules: sides wasm${AVAILABLE.native.map((name) => `, native-${name}`).join("")}${AVAILABLE.missing.map((reason) => `; NATIVE MISSING: ${reason}`).join("")}`);

if (AVAILABLE.native.length === 0 && process.platform !== "linux") {
  throw new Error(`no native host on ${process.platform}: ${AVAILABLE.missing.join("; ")}. Only the ubuntu job (WebAssembly only) may run without it.`);
}

/** What a failure of a rule says first (the rule's name), then the shrunk app, as the plant run prints it. */
function failure(rule: string, spec: AppSpec, what: string): Error {
  return new Error(`${rule}: ${what}\nnodes: ${spec.nodes.length}\nspec-json: ${JSON.stringify(spec)}\napp.tsx:\n${printApp(spec)}`);
}

const ONE_NODE: AppSpec = { nodes: [{ parent: -1, kind: "View", style: [] }] };

function covered(base: Property<[AppSpec], Promise<void>>): Property<[AppSpec], Promise<void>> {
  let result = base.example([ONE_NODE]);

  for (const [label, share] of SHARES) result = result.cover(label, share);

  return result;
}

export function appsFor(check: (spec: AppSpec) => Promise<void>): Property<[AppSpec], Promise<void>> {
  return covered(
    property(appGen(SCHEMA_TABLES), async (spec) => {
      for (const label of labelsOf(spec)) collect(label);
      await check(spec);
    }),
  );
}

export function fail(rule: string, spec: AppSpec, side: Side, what: string): never {
  throw failure(rule, spec, `${side.name}: ${what}`);
}
