/**
 * Rules: [valid-never-fails], [layout-sane], [backends-agree] and [replays-exactly] (trees) over generated apps (D-63, T1). The
 * failure list is the T1 table of tools/tear/README.md (rows 1 to 20), written before this file's code:
 *
 *  1. Generated apps are mostly trivial. [coverage-shares]
 *  2. The generator makes invalid apps. [valid-by-construction]
 *  3. A failing app does not shrink to something readable. [plants-shrink-small]
 *  4. The printer writes source that is not the app that failed. [printed-equals-interpreter]
 *  5. The interpreter app has the bug, not the engine. [interpreter-is-small]
 *  6. The drive mode drifts from --script. [drive-equals-script]
 *  7. A reply line is written before the frame work finished. [state-is-quiet]
 *  8. A failed case leaves scx-app running. [no-strays]
 *  9. Both backends share a bug and agree. [each-side-alone]
 * 10. Cross-OS tree hashes differ for a real reason. [tree-hashes-reported]
 * 11. The spec reaches the native process changed. [spec-transport]
 * 12. The same bundle is not the same on both hosts. [one-bundle]
 * 13. A native host call never returns. [drive-timeout]
 * 14. The native binary is missing or has no planted bugs. [plant-binary]
 * 15. The seed is not fixed. [seed-fixed]
 * 16. The spec carries a value the call-site check refuses. [color-range]
 * 17. A tear step goes over its time. [step-times]
 * 18. A job with no native build passes by not running the native rules. [native-reported]
 * 19. A pin stops reproducing. [pins-run]
 * 20. The plant list runs a stale bundle. [fresh-bundle]
 */

import { collect, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Property } from "@anomaly/tear/pbt";

import { appGen } from "../gen/app.ts";
import { printApp } from "../gen/print-app.ts";
import { childrenOf, labelsOf } from "../gen/spec.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { fnv1a, observe, observeShared, sidesAvailable } from "../hosts/observe.ts";
import { killStrays } from "../hosts/native.ts";

import type { AppSpec, NodeSpec } from "../gen/spec.ts";
import type { Side } from "../hosts/observe.ts";

const SEED = 1n;
const TIMEOUT_MS = 900_000;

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

const AVAILABLE = sidesAvailable();

/** One line per run: which sides the rules ran on, so a job with no native build says so ([native-reported]). */
console.log(`mount rules: sides wasm${AVAILABLE.native.map((name) => `, native-${name}`).join("")}${AVAILABLE.missing.map((reason) => `; NATIVE MISSING: ${reason}`).join("")}`);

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

function appsFor(check: (spec: AppSpec) => Promise<void>): Property<[AppSpec], Promise<void>> {
  return covered(
    property(appGen(SCHEMA_TABLES), async (spec) => {
      for (const label of labelsOf(spec)) collect(label);
      await check(spec);
    }),
  );
}

function fail(rule: string, spec: AppSpec, side: Side, what: string): never {
  throw failure(rule, spec, `${side.name}: ${what}`);
}

propTest(
  "valid-never-fails",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "mount" },
  appsFor(async (spec) => {
    for (const side of await observeShared(spec)) {
      const [first] = side.problems;

      if (first !== undefined) fail("valid-never-fails", spec, side, first);
    }
  }),
);

type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

type Dumped = { readonly id: number; readonly type: string; readonly key?: string | null; readonly rect?: Rect; readonly children?: readonly Dumped[] };

function walk(node: Dumped, visit: (each: Dumped) => void): void {
  visit(node);

  for (const child of node.children ?? []) walk(child, visit);
}

function insane(rect: Rect): string | undefined {
  const parts = [rect.x, rect.y, rect.width, rect.height];

  if (!parts.every((part) => Number.isFinite(part))) return "a rect is not finite";

  if (rect.width < 0 || rect.height < 0) return `a rect has a negative size (${rect.width} x ${rect.height})`;

  return undefined;
}

/** The spec's nodes in tree order: each node, then its children in order. */
function preorder(spec: AppSpec): readonly NodeSpec[] {
  const visit = (index: number): readonly NodeSpec[] => {
    const node = spec.nodes[index];

    return node === undefined ? [] : [node, ...childrenOf(spec, index).flatMap(visit)];
  };

  return visit(0);
}

function checkLayout(spec: AppSpec, side: Side): void {
  const rule = "layout-sane";
  // SAFETY: the dump is tree::dump_json, whose nodes have these fields (engine/tree/src/dump.cc).
  const root = JSON.parse(side.tree) as Dumped;
  const ids = new Set<number>();
  const keys: string[] = [];

  walk(root, (node) => {
    const problem = node.rect === undefined ? undefined : insane(node.rect);

    if (problem !== undefined) fail(rule, spec, side, `${node.type} ${node.id} (${node.key ?? "no key"}): ${problem}`);

    if (ids.has(node.id)) fail(rule, spec, side, `id ${node.id} is on two nodes`);
    ids.add(node.id);

    if (node.key !== undefined && node.key !== null) keys.push(node.key);
  });

  const wanted = preorder(spec).flatMap((node) => (node.key === undefined ? [] : [node.key]));

  if (keys.join(",") !== wanted.join(",")) fail(rule, spec, side, `the keys in the tree are [${keys.join(",")}], the spec's are [${wanted.join(",")}]`);
}

propTest(
  "layout-sane",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "mount" },
  appsFor(async (spec) => {
    for (const side of await observeShared(spec)) {
      if (side.tree === "") fail("layout-sane", spec, side, `no tree (${side.problems.join("; ")})`);
      checkLayout(spec, side);
    }
  }),
);

propTest(
  "backends-agree",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "mount" },
  appsFor(async (spec) => {
    const [reference, ...others] = await observeShared(spec);

    for (const side of others) {
      if (side.tree !== reference?.tree) fail("backends-agree", spec, side, `its tree differs from ${reference?.name ?? "the first side"}'s (hash ${side.hash} and ${reference?.hash ?? ""})`);
    }
  }),
);

propTest(
  "replays-exactly",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "mount" },
  appsFor(async (spec) => {
    // Both runs fresh: a shared first run would make this rule's result depend on which earlier case ran the app, and its failures
    // would not replay.
    const first = await observe(spec);
    const second = await observe(spec);

    for (const [index, side] of second.entries()) {
      if (side.tree !== first[index]?.tree) fail("replays-exactly", spec, side, "the second run built a different tree (ids included)");
    }
  }),
);

/** The hashes of a fixed batch, one per app: the same on every OS (D-57, D-58), reported per app when they are not. */
const FIXTURE = join("tools", "tear", "fixtures", "tree-hashes.json");
const BATCH = 20;
const ARTIFACTS = join("artifacts", "tear", "t1");

describe("tree hashes", () => {
  test("[tree-hashes-reported] the fixed batch has the recorded hashes on every side", async () => {
    const { sample } = await import("@anomaly/tear/pbt");
    const specs = sample(appGen(SCHEMA_TABLES), { seed: 1, count: BATCH }).map((drawn) => drawn.value);
    const computed: string[] = [];
    const differing: string[] = [];

    for (const spec of specs) {
      const sides = await observe(spec);

      computed.push(fnv1a(sides[0]?.tree ?? ""));

      for (const side of sides) {
        if (side.hash !== computed.at(-1)) differing.push(`app ${computed.length - 1}: ${side.name} hash ${side.hash} is not wasm's ${computed.at(-1)}`);
      }
    }

    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `tree-hashes-${process.platform}.json`), `${JSON.stringify({ hashes: computed })}\n`);

    if (!existsSync(FIXTURE)) throw new Error(`${FIXTURE} is missing; computed ${JSON.stringify(computed)}`);
    // SAFETY: the fixture is this test's own file: { "hashes": string[] }.
    const recorded = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { hashes: string[] }).hashes;

    for (const [index, hash] of computed.entries()) {
      if (recorded[index] !== hash) differing.push(`app ${index}: ${process.platform} computed ${hash}, the fixture has ${recorded[index]}`);
    }

    console.log(`tree hashes on ${process.platform}: ${BATCH} apps, ${differing.length} differ`);
    expect(differing).toEqual([]);
  }, TIMEOUT_MS);
});

afterAll(() => {
  const strays = killStrays();

  expect(strays).toEqual([]);
});
