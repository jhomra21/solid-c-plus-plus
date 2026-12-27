import { BACKENDS } from "../../e2e/js.ts";
import { finalSpec } from "../gen/edits.ts";
import { nativeMissing, openGen, openNative, runEdits, runGenEdits } from "./native.ts";
import { genAppBundle } from "./bundle.ts";
import { runOnWasm } from "./wasm.ts";

import type { AppSpec } from "../gen/spec.ts";
import type { Json } from "../gen/values.ts";
import type { NativeHost, State } from "./native.ts";

/**
 * What the mount rules see of one spec on one side: the tree dump after layout (ids included) and the problems the side itself
 * reports (a throw, an engine refusal, error reports, a batch left pending, a timer already due, a broken tree invariant). Each side
 * is looked at alone first, so a bug both sides share is still seen ([each-side-alone]).
 */

export type Side = {
  /** "wasm", or "native-v8" and "native-jsc" (the backend of the preset). */
  readonly name: string;
  readonly tree: string;
  readonly problems: readonly string[];
  /** FNV-1a of the dump, as the native `state` reply writes it. */
  readonly hash: string;
};

const FNV_OFFSET = 14695981039346656037n;
const FNV_PRIME = 1099511628211n;
const MASK = 0xffffffffffffffffn;

/** FNV-1a 64 of the UTF-8 bytes, as 16 hex digits: the hash drive.cc puts in a `state` reply. */
export function fnv1a(text: string): string {
  let hash = FNV_OFFSET;

  for (const byte of new TextEncoder().encode(text)) hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & MASK;

  return hash.toString(16).padStart(16, "0");
}

/** The sides this machine can run: WebAssembly always, native for each backend with a binary. A native binary that is missing is named. */
export type Available = { readonly native: readonly string[]; readonly missing: readonly string[] };

export function sidesAvailable(): Available {
  const native: string[] = [];
  const missing: string[] = [];

  for (const backend of BACKENDS) {
    const reason = nativeMissing(backend);

    if (reason === undefined) native.push(backend.name);
    else missing.push(reason);
  }

  return { native, missing };
}

async function wasmSide(spec: AppSpec): Promise<Side> {
  const bundle = await genAppBundle();
  const problems: string[] = [];
  let tree = "";

  try {
    const run = await runOnWasm(bundle, spec);

    tree = run.tree;
    problems.push(...run.errors.map((message) => `the app threw: ${message}`));

    if (run.refusal !== "") problems.push(`the engine refused a batch: ${run.refusal}`);
  } catch (thrown) {
    problems.push(`the app threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
  }

  return { name: "wasm", tree, problems, hash: fnv1a(tree) };
}

async function nativeSide(backendName: string, spec: AppSpec): Promise<Side> {
  const backend = BACKENDS.find((candidate) => candidate.name === backendName);

  if (backend === undefined) throw new Error(`no backend ${backendName}`);
  const bundle = await genAppBundle();
  const problems: string[] = [];
  const host = await openNative(backend, bundle, spec);

  try {
    const state = await host.state();

    if (state.errors !== 0) problems.push(`the app reported ${state.errors} error(s)`);

    if (state.pendingBatch) problems.push("a batch was still pending after the step");

    if (state.nextTimer !== null && state.nextTimer <= state.clock) problems.push(`a timer was already due (next ${state.nextTimer}, clock ${state.clock})`);

    if (state.invariants !== null && state.invariants !== "") problems.push(`tree invariant: ${state.invariants}`);
    const tree = await host.tree();

    return { name: `native-${backendName}`, tree, problems, hash: state.treeHash };
  } finally {
    await host.close();
  }
}

/**
 * The spec on WebAssembly and on every native backend this machine has, each side in its own process or engine, run together. A host
 * that cannot run at all is a failure of the rule that asked.
 */
export async function observe(spec: AppSpec): Promise<readonly Side[]> {
  const { native } = sidesAvailable();

  return allSides([wasmSide(spec), ...native.map((name) => nativeSide(name, spec))]);
}

/**
 * Every side's result, once every side has ended. A side that throws is reported only then, and the first in side order wins, so a
 * failing case leaves no side running into the next one and reads the same whichever side was faster ([all-sides-settle]).
 */
async function allSides<T>(sides: readonly Promise<T>[]): Promise<readonly T[]> {
  const settled = await Promise.allSettled(sides);

  return settled.map((side) => {
    if (side.status === "rejected") throw side.reason;

    return side.value;
  });
}

/** The tree with no ids, and no empty text node: the same tree from the builder, which makes a text node for "", and from the JS app, which does not. */
export function normalized(tree: string): string {
  return JSON.stringify(JSON.parse(tree), (name: string, value: Json) => (name === "id" ? undefined : value)).replaceAll(',{"type":"text_node","text":""}', "").replaceAll('{"type":"text_node","text":""}', "");
}

/** What the edit rules see of one side: the app with its edits run, and the same app as a fresh mount of the tree the edits end at. */
export type Edited = {
  /** "wasm", "native-v8", "native-jsc" or "gen" (the C++ app on scx-gen). */
  readonly name: string;
  readonly edited: string;
  readonly fresh: string;
  readonly problems: readonly string[];
  /** The counts of the edited run: nodes, timers, listeners and handlers. */
  readonly counts: Counts;
  /** The counts of the fresh mount. */
  readonly freshCounts: Counts;
};

export type Counts = Pick<State, "nodes" | "timers" | "listeners" | "handlers">;

const NO_COUNTS: Counts = { nodes: 0, timers: 0, listeners: 0, handlers: null };

function problemsOf(state: State): string[] {
  const problems: string[] = [];

  if (state.errors !== 0) problems.push(`the app reported ${state.errors} error(s)`);

  if (state.pendingBatch) problems.push("a batch was still pending after the step");

  if (state.invariants !== null && state.invariants !== "") problems.push(`tree invariant: ${state.invariants}`);

  return problems;
}

async function observeHost(open: () => Promise<NativeHost>, run: (host: NativeHost) => Promise<void>): Promise<{ readonly tree: string; readonly state: State; readonly stopped: readonly string[] }> {
  const host = await open();
  const stopped: string[] = [];

  try {
    // A step the app failed is a finding of the rule that ran it, so it is reported with the rest and not thrown here.
    await run(host).catch((thrown: Error) => stopped.push(thrown.message));

    return { tree: await host.tree(), state: await host.state(), stopped };
  } finally {
    await host.close();
  }
}

async function editedWasm(spec: AppSpec): Promise<Edited> {
  const bundle = await genAppBundle();
  const run = await runOnWasm(bundle, spec);
  const fresh = await runOnWasm(bundle, finalSpec(spec));
  const problems = [...run.errors, ...fresh.errors].map((message) => `the app threw: ${message}`);

  if (run.refusal !== "") problems.push(`the engine refused a batch: ${run.refusal}`);

  return { name: "wasm", edited: run.tree, fresh: fresh.tree, problems, counts: NO_COUNTS, freshCounts: NO_COUNTS };
}

async function editedNative(backendName: string, spec: AppSpec): Promise<Edited> {
  const backend = BACKENDS.find((candidate) => candidate.name === backendName);

  if (backend === undefined) throw new Error(`no backend ${backendName}`);
  const bundle = await genAppBundle();
  const edited = await observeHost(() => openNative(backend, bundle, spec), (host) => runEdits(host, spec));
  const fresh = await observeHost(() => openNative(backend, bundle, finalSpec(spec)), () => Promise.resolve());

  return { name: `native-${backendName}`, edited: edited.tree, fresh: fresh.tree, problems: [...edited.stopped, ...problemsOf(edited.state), ...problemsOf(fresh.state)], counts: edited.state, freshCounts: fresh.state };
}

async function editedGen(spec: AppSpec): Promise<Edited> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const edited = await observeHost(() => openGen(backend, spec), (host) => runGenEdits(host, spec));
  const fresh = await observeHost(() => openGen(backend, finalSpec(spec)), () => Promise.resolve());

  return { name: "gen", edited: edited.tree, fresh: fresh.tree, problems: [...edited.stopped, ...problemsOf(edited.state), ...problemsOf(fresh.state)], counts: edited.state, freshCounts: fresh.state };
}

/** The app with its edits on WebAssembly, on every native backend and on scx-gen, each next to a fresh mount of the tree the edits end at. */
export async function observeEdits(spec: AppSpec): Promise<readonly Edited[]> {
  const { native } = sidesAvailable();

  return allSides([editedWasm(spec), ...native.map((name) => editedNative(name, spec)), ...(native.length > 0 ? [editedGen(spec)] : [])]);
}

const sharedEdits = new Map<string, Promise<readonly Edited[]>>();

/** observeEdits(), shared between the rules of one process, as observeShared() is. */
export function observeEditsShared(spec: AppSpec): Promise<readonly Edited[]> {
  const key = JSON.stringify(spec);
  const known = sharedEdits.get(key);

  if (known !== undefined) return known;

  if (sharedEdits.size >= SHARED_LIMIT) sharedEdits.clear();
  const pending = observeEdits(spec);

  sharedEdits.set(key, pending);

  return pending;
}

/** The most observations kept for sharing; the rules of one file draw the same apps in the same order, so recent ones are what repeat. */
const SHARED_LIMIT = 4096;
const shared = new Map<string, Promise<readonly Side[]>>();

/**
 * observe(), shared between the rules of one process: every rule draws the same apps from the same seed, so each app is run once and
 * each rule checks that one observation. replays-exactly does not use it: both of its runs are fresh, so its result does not depend
 * on which case ran first and its failures replay.
 */
export function observeShared(spec: AppSpec): Promise<readonly Side[]> {
  const key = JSON.stringify(spec);
  const known = shared.get(key);

  if (known !== undefined) return known;

  if (shared.size >= SHARED_LIMIT) shared.clear();
  const pending = observe(spec);

  shared.set(key, pending);

  return pending;
}
