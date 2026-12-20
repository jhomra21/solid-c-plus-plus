import { BACKENDS } from "../../e2e/js.ts";
import { nativeMissing, openNative } from "./native.ts";
import { genAppBundle } from "./bundle.ts";
import { runOnWasm } from "./wasm.ts";

import type { AppSpec } from "../gen/spec.ts";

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

  return Promise.all([wasmSide(spec), ...native.map((name) => nativeSide(name, spec))]);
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
