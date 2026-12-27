/**
 * The batches of [earlier-batch-survives] and [refused-chunk-drops-one-batch] (tools/tear/README.md, G2c and G2d): the app's edits as batches that commit from timers with no
 * frame between, run with small writer buffers on a host and compared with the same host with the shipped sizes. Returns what is
 * wrong, or an empty string.
 */

import { BACKENDS } from "../../e2e/js.ts";
import type { Queued } from "../pins/batch-loses-earlier.ts";
import type { AppSpec } from "../gen/spec.ts";
import { genAppBundle } from "./bundle.ts";
import { openNativeJson } from "./native.ts";
import { sidesAvailable } from "./observe.ts";
import { runLaunched } from "./wasm.ts";
import type { Buffers } from "./wasm.ts";
import { resolveSpec } from "../gen/edits.ts";
import type { Edit, Launched, TimerWork } from "../gen/edits.ts";

/** Small enough that an app of a few nodes flushes, large enough that each op of a generated app fits. */
export const SMALL: Buffers = { opWords: 64, stringBytes: 1024 };

/** The smallest op buffer the native host takes; its string area stays the shipped one. */
const NATIVE_SMALL_WORDS = 64;

/** More than the native host's string area (262,144 bytes) and more than the small one of WebAssembly. */
const TOO_BIG = { wasm: SMALL.stringBytes + 1, native: 262_145 } as const;

const SHIPPED: Buffers = { opWords: 65_536, stringBytes: 262_144 };

/** Each one nearly fills the shipped string buffer, and together they pass the engine's 16 MiB of pending chunks. */
const PAST_THE_CHUNK_LIMIT: readonly string[] = Array.from({ length: 70 }, (_, index) => (index % 2 === 0 ? "a" : "b").repeat(250_000));

const insert = (text: string): Edit => ({ op: "insert", parent: [], at: 0, node: { kind: "Text", style: [], text } });

/** Ten short inserts are more words than the small op buffer holds, so a batch of them flushes. */
const SHORT_INSERTS: readonly Edit[] = Array.from({ length: 10 }, () => insert("ab"));

function launchOf({ spec, last, read }: Queued, tooBig: number, failed: boolean): Launched {
  // The last earlier batch changes the root, so losing the earlier batches always shows in the tree.
  const marker = { op: "style" as const, a: 0, b: 0, c: 0, entry: { key: "width", value: 4321 }, flag: true };
  const { nodes, edits } = resolveSpec({ nodes: spec.nodes, edits: [...(spec.edits ?? []), marker] }).resolved;
  const sentLast = [...(last === "fails" ? [] : SHORT_INSERTS), ...(last === "applies-after-flush" ? [] : [insert("x".repeat(tooBig))])];
  const sent = failed || last === "applies-after-flush" ? sentLast : [];
  const work: ("edit" | "read")[] = sent.map(() => "edit");

  if (read === "inside" && work.length > 0) work.splice(Math.floor(work.length / 2), 0, "read");
  const timers: TimerWork[] = [...edits.map((): TimerWork => ["edit"]), ...(read === "between" ? [["read"] as const] : []), ...(work.length > 0 ? [work] : [])];

  return { nodes, edits: [...edits, ...sent], timers };
}

type Native = { readonly tree: string; readonly errors: number };

async function onNative(backend: (typeof BACKENDS)[number], launch: Launched, opWords: number): Promise<Native> {
  const host = await openNativeJson(backend, await genAppBundle(), JSON.stringify(launch), { opWords });

  try {
    await host.attempt({ step: "call", fn: "scxSchedule" });
    await host.attempt({ step: "wait", ms: 1 });

    return { tree: await host.tree(), errors: (await host.state()).errors };
  } finally {
    await host.close();
  }
}

/** A committed batch, then the batch the engine refuses a chunk of (`failed`), then a later one that has to apply. */
function refusedLaunch(spec: AppSpec, failed: boolean): Launched {
  const { nodes, edits } = resolveSpec(spec).resolved;
  const earlier = [...edits, insert("held")];
  const big = failed ? PAST_THE_CHUNK_LIMIT.map((text): Edit => ({ op: "text", path: [0], text })) : [];
  // The read at its end comes after the refused chunk and before the writer drops the batch.
  const refused: TimerWork = [...big.map(() => "edit" as const), "read"];
  const timers: TimerWork[] = [...earlier.map((): TimerWork => ["edit"]), ...(failed ? [refused] : []), ["edit"]];

  return { nodes, edits: [...earlier, ...big, insert("after")], timers };
}

/**
 * What is wrong on WebAssembly, else on a native engine. The two run at once, which a native case being its own processes allows,
 * to keep a CI job under its time.
 */
export async function onBothHosts(wasm: Promise<string>, native: Promise<string>): Promise<string> {
  const [first, second] = await Promise.all([wasm, native]);

  return first || second;
}

export async function refusedChunkOnWasm(spec: AppSpec): Promise<string> {
  const bundle = await genAppBundle();
  const got = await runLaunched(bundle, refusedLaunch(spec, true), SHIPPED);
  const want = await runLaunched(bundle, refusedLaunch(spec, false), SHIPPED);
  const error = got.errors[0] ?? "";

  if (!error.includes("(chunk_rejected)")) return "wasm: the batch past the chunk limit was not reported as refused: " + (error || "no error");

  if (got.refusal !== "") return "wasm: the engine reported a refused batch: " + got.refusal;

  return got.tree === want.tree ? "" : "wasm: the tree is not the same batches without the dropped one";
}

export async function refusedChunkOnNative(spec: AppSpec): Promise<string> {
  const names = sidesAvailable().native;

  for (const backend of BACKENDS.filter((each) => names.includes(each.name))) {
    const [got, want] = await Promise.all([onNative(backend, refusedLaunch(spec, true), SHIPPED.opWords), onNative(backend, refusedLaunch(spec, false), SHIPPED.opWords)]);

    if (got.errors !== 1) return backend.name + ": " + String(got.errors) + " error(s) reported, not 1";

    if (got.tree !== want.tree) return backend.name + ": the tree is not the same batches without the dropped one";
  }

  return "";
}

export async function keptOnWasm(queued: Queued): Promise<string> {
  const bundle = await genAppBundle();
  const got = await runLaunched(bundle, launchOf(queued, TOO_BIG.wasm, true), SMALL);
  const want = await runLaunched(bundle, launchOf(queued, TOO_BIG.wasm, false), SHIPPED);
  const failed = queued.last !== "applies-after-flush";
  const error = got.errors[0] ?? "";

  if (failed && !error.includes("(overflow)")) return "the batch that cannot fit was not reported as an overflow: " + (error || "no error");

  if (!failed && error !== "") return "a batch that fits by flushing failed: " + error;

  if (got.refusal !== "") return "the engine refused a batch: " + got.refusal;

  return got.tree === want.tree ? "" : "the tree is not the earlier batches" + (failed ? " without the failed one" : " and the flushed one");
}

export async function keptOnNative(queued: Queued): Promise<string> {
  const names = sidesAvailable().native;

  for (const backend of BACKENDS.filter((each) => names.includes(each.name))) {
    const [got, want] = await Promise.all([onNative(backend, launchOf(queued, TOO_BIG.native, true), NATIVE_SMALL_WORDS), onNative(backend, launchOf(queued, TOO_BIG.native, false), SHIPPED.opWords)]);
    const errors = queued.last === "applies-after-flush" ? 0 : 1;

    if (got.errors !== errors) return backend.name + ": " + String(got.errors) + " error(s) reported, not " + String(errors);

    if (got.tree !== want.tree) return backend.name + ": the tree is not the earlier batches" + (errors === 1 ? " without the failed one" : " and the flushed one");
  }

  return "";
}
