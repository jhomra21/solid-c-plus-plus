import { EventBit } from "../../../schema/generated/schema.ts";

import type { Host } from "./host.ts";
import { SCRATCH_EVENTS_DROPPED, eventsView, scratchView } from "./host.ts";
import type { OpWriter } from "./op-writer.ts";
import type { SceneNode } from "./shadow-tree.ts";

/**
 * Events from the engine to the app's handlers (plan section 2, Phase 2 M3). The engine writes one
 * record per event into the event buffer (five words: kind, node id, x, y, time) and, once per
 * frame that has records waiting, calls the function registered with host.onDispatch. This module
 * is that function: it reads the records between the read and the write cursor, moves the read
 * cursor itself, and calls the handler the app set for the node's id.
 *
 * The handler table is keyed by the full node id, generation included, so a record for a node that
 * was destroyed, or whose slot a newer node took over, finds nothing and is counted as dropped
 * (the host reads the count from scratch). It holds the node as well, and a node that was removed
 * but is not destroyed yet counts as gone. The LISTEN mask is written when a handler appears or
 * goes, never when it is replaced, so the table and the mask cannot drift.
 *
 * Ways this can fail, each with an E2E case in tools/e2e/events.test.ts: [stale-node],
 * [handler-destroys], [buffer-full], [corrupt-cursors], [handler-throws], [listen-drift].
 */

const WORDS_BEFORE_RECORDS = 5;
const WORDS_PER_RECORD = 5;
const WRITE_CURSOR = 2;
const READ_CURSOR = 3;

/** What a handler is called with: nothing yet. */
export type PressHandler = () => void;

type Entry = { readonly node: SceneNode; handler: PressHandler };

type Binding = {
  readonly host: Host;
  readonly table: Map<number, Entry>;
};

let bound: Binding | undefined;

function attached(node: SceneNode): boolean {
  for (let current: SceneNode | undefined = node; current !== undefined; current = current.parent) {
    if (current.kind === "root") return true;
  }

  return false;
}

/** The records between the cursors, or undefined when the header is not one JS may read. */
function pending(words: Uint32Array): { readonly read: number; readonly write: number } | undefined {
  const write = words[WRITE_CURSOR] ?? 0;
  const read = words[READ_CURSOR] ?? 0;

  // The engine checks the header again after this call and reports a broken one; JS only has to
  // stay inside the words it was given.
  if (words.length === 0 || write > words.length || read < WORDS_BEFORE_RECORDS || read > write) return undefined;

  return { read, write };
}

/** Runs the handler of one record; false when the record's node is gone. */
function deliver(binding: Binding, words: Uint32Array, at: number, failures: unknown[]): boolean {
  if (words[at] !== EventBit.press) return true;
  const entry = binding.table.get(words[at + 1] ?? 0);

  if (entry === undefined || !entry.node.alive || !attached(entry.node)) return false;

  try {
    entry.handler();
  } catch (failure) {
    failures.push(failure);
  }

  return true;
}

function dispatch(binding: Binding): void {
  const words = eventsView(binding.host.buffers());
  const range = pending(words);

  if (range === undefined) return;

  // The cursor moves first, so a handler that throws cannot make the engine hand the same records
  // out twice.
  words[READ_CURSOR] = range.write;

  let dropped = 0;
  const failures: unknown[] = [];

  for (let at = range.read; at + WORDS_PER_RECORD <= range.write; at += WORDS_PER_RECORD) {
    if (!deliver(binding, words, at, failures)) dropped += 1;
  }

  scratchView(binding.host.buffers())[SCRATCH_EVENTS_DROPPED] = dropped;

  // One failure is the dispatch's error, so the host reports it once; the others are logged.
  for (const extra of failures.slice(1)) console.error(extra instanceof Error ? extra.message : String(extra));

  if (failures.length > 0) throw failures[0];
}

/** Connects the engine's events to a new, empty handler table. Called by render(). */
export function connectEvents(host: Host): void {
  const binding: Binding = { host, table: new Map() };

  bound = binding;
  host.onDispatch(() => dispatch(binding));
}

/** Sets, replaces or (with undefined) removes the press handler of a node. */
export function setPress(writer: OpWriter, node: SceneNode, value: PressHandler | undefined): void {
  const table = bound?.table;

  if (table === undefined) throw new Error("render() was not called: there is no engine to listen to");

  if (value !== undefined && !(value instanceof Function)) {
    throw new TypeError(`onPress expects a function or undefined, got ${String(value)}`);
  }

  const had = table.get(node.id);

  if (value === undefined) {
    if (had === undefined) return;
    table.delete(node.id);
    writer.listen(node.id, 0);

    return;
  }

  if (had === undefined) {
    table.set(node.id, { node, handler: value });
    writer.listen(node.id, EventBit.press);
  } else {
    had.handler = value;
  }
}

/** Forgets the handlers of destroyed nodes. */
export function forgetPress(ids: readonly number[]): void {
  for (const id of ids) bound?.table.delete(id);
}

/** How many nodes have a press handler. */
export function pressCount(): number {
  return bound?.table.size ?? 0;
}
