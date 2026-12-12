/**
 * The five functions the engine puts on globalThis.__scx_host (plan section 2, "Host bridge"), and
 * nothing else: this is the whole surface JS sees. engine/js-host/src/host_bridge.cc defines them.
 */

/** Views over native memory. Their byteLength becomes 0 when the engine replaces the buffers. */
export type HostBuffers = {
  /** The op buffer: header words, then ops (schema/ops.json). */
  readonly ops: ArrayBuffer;
  /** The string arena the ops point into. */
  readonly strings: ArrayBuffer;
  /** Eight doubles the engine writes read-call results into (measure). */
  readonly scratch: ArrayBuffer;
  readonly version: number;
};

export type Host = {
  buffers(): HostBuffers;
  /** Hands the ops written so far to the engine as a pending chunk and empties the buffer. */
  flushChunk(): boolean;
  /** Asks the window for a frame: the on-demand loop wakes and runs the frame order. */
  requestFrame(): void;
  /** Applies what is committed, lays out, and writes [x, y, width, height] into scratch. 1 or 0. */
  measure(id: number): number;
  /** Registers the callback the engine will call for input events. A stub in M3. */
  onDispatch(callback: (event: number) => void): void;
};

/** The host the engine installed, or undefined when this script runs outside scx. */
export function installedHost(): Host | undefined {
  // SAFETY: the engine defines this global as the Host above; outside the engine it is absent.
  return (globalThis as { readonly __scx_host?: Host }).__scx_host;
}
