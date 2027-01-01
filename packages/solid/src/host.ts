/**
 * The functions the engine puts on globalThis.__scx_host (plan section 2, "Host bridge"), and
 * nothing else: this is the whole surface JS sees. engine/js-host/src/host_bridge.cc defines them.
 */

/**
 * Views over native memory. Their byteLength becomes 0 when the engine replaces the buffers.
 *
 * A native host hands each buffer as its own ArrayBuffer. The browser host (engine/wasm/web) cannot:
 * the buffers live inside the WebAssembly module's one memory, so it hands typed arrays that start at
 * the buffer's offset in it. Memory growth detaches that memory's ArrayBuffer, and these views then
 * report a length of 0 like a replaced native buffer does.
 */
export type HostBuffers = {
  /** The op buffer: header words, then ops (schema/ops.json). */
  readonly ops: ArrayBuffer | Uint32Array;
  /** The string arena the ops point into. */
  readonly strings: ArrayBuffer | Uint8Array;
  /** Eight doubles the engine writes read-call results into (measure). */
  readonly scratch: ArrayBuffer | Float64Array;
  /** The event buffer: five header words, then five-word records (engine/tree/event_buffer.h). */
  readonly events: ArrayBuffer | Uint32Array;
  readonly version: number;
};

/** Scratch slots besides the rect of a read: records JS dropped, and the engine's "broken" flag. */
export const SCRATCH_EVENTS_DROPPED = 8;
export const SCRATCH_BROKEN = 9;

export function eventsView(buffers: HostBuffers): Uint32Array {
  return buffers.events instanceof Uint32Array ? buffers.events : new Uint32Array(buffers.events);
}

export function opsView(buffers: HostBuffers): Uint32Array {
  return buffers.ops instanceof Uint32Array ? buffers.ops : new Uint32Array(buffers.ops);
}

export function stringsView(buffers: HostBuffers): Uint8Array {
  return buffers.strings instanceof Uint8Array ? buffers.strings : new Uint8Array(buffers.strings);
}

export function scratchView(buffers: HostBuffers): Float64Array {
  return buffers.scratch instanceof Float64Array ? buffers.scratch : new Float64Array(buffers.scratch);
}

export type Host = {
  buffers(): HostBuffers;
  /** Applies the batches already committed, then hands the ops written so far to the engine as a pending chunk and empties the buffer. */
  flushChunk(): boolean;
  /** Applies the batches already committed, then drops the pending chunks: the batch they are part of was given up. */
  discardChunks(): void;
  /** Asks the window for a frame: the on-demand loop wakes and runs the frame order. */
  requestFrame(): void;
  /** Applies what is committed, lays out, and writes [x, y, width, height] into scratch. 1 or 0. */
  measure(id: number): number;
  /** The id of the topmost node at the point (window logical points), or 0. Applies and lays out first. */
  hitTest(x: number, y: number): number;
  /** Registers the function the engine calls once per frame that has event records waiting. */
  onDispatch(callback: () => void): void;
  /**
   * Asks a C++ service for an answer, which comes through onAnswers in a later turn. `args` is the JSON of a list. Returns 0, or why
   * the call was refused at once (services::Refusal in engine/services). An id must be larger than the last one: a TypeError.
   */
  serviceCall(id: number, service: string, method: string, args: string): number;
  /** Nobody waits for that call any more. */
  serviceCancel(id: number): void;
  /**
   * Registers the function the engine calls, once per turn that has some, with four arguments for each answer: "answer" ("event" is
   * kept for what a service says by itself), the call's id, 1 for a value or 0 for a failure, and the JSON.
   */
  onAnswers(callback: (...fields: readonly (string | number)[]) => void): void;
};

/** The host the engine installed, or undefined when this script runs outside scx. */
export function installedHost(): Host | undefined {
  // SAFETY: the engine defines this global as the Host above; outside the engine it is absent.
  return (globalThis as { readonly __scx_host?: Host }).__scx_host;
}
