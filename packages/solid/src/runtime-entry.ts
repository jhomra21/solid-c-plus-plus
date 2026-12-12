import * as scx from "./index.ts";

/**
 * The entry of the shared runtime script: Solid and this package's renderer, with no app code. It
 * puts everything @scx/solid exports on one global, `__scx_solid`, and does nothing else: it reads no
 * host global and writes no op, so the engine can run it once at build time and keep the resulting
 * heap as a V8 startup snapshot (D-46). An app bundle made for the "app" target imports from this
 * global instead of bundling its own copy of Solid (bundle.ts).
 */

// SAFETY: __scx_solid is a global this script owns; app bundles read it by name (bundle.ts).
(globalThis as { __scx_solid?: typeof scx }).__scx_solid = scx;
