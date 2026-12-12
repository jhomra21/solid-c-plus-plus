# scx-js-host

The Host bridge and the session, written against `scx-js` only (no V8). The plan listed them with the V8 backend; they are here so the JavaScriptCore backend reuses them.

- `HostBridge` puts one global on the runtime, `__scx_host`, with five functions and nothing else: `buffers()` (ArrayBuffers over the Document's op buffer, string arena and a scratch Float64Array), `flushChunk()`, `requestFrame()`, `measure(id)` (applies, lays out, writes [x, y, width, height] into the scratch) and `onDispatch(callback)` (a stub in M3). JS writes ops into the same buffers the C++ `OpWriter` uses; the Document applies them at COMMIT.
- `Session` owns the bridge and runs the frame order: an optional `__scx_frame` global (Solid's flush), then the microtask drain, then the batch applied. It collects every problem as a `Report` (a JS throw, an unhandled rejection, a batch the decoder refused with its reason) so the host can print it and carry on with the last good tree.

`HostBridge::replace_buffers` is the only sanctioned way to swap the op buffer: it detaches the old views first. See the header comments for the failure list.
