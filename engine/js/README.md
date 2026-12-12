# scx-js

The engine-agnostic JS interface, in the style of React Native's JSI (D-11). `scx/js/runtime.h` has everything the rest of the engine knows about a JS engine: `Runtime` (eval, host functions, objects, ArrayBuffers over native memory, calls, explicit microtask drain), `Value`, `Object` and `Error`. No V8 header is included here or anywhere outside `engine/js-v8`. A JavaScriptCore backend (M3b) implements `Runtime` and nothing else changes.

`globals.h` installs `console` and `queueMicrotask` on any runtime. `call_global` calls a global function by name.

The header comment of `runtime.h` lists the eleven ways this layer can fail, each with the name of its E2E case in `tools/e2e/js-bridge.test.ts`.

Links only `scx::core`.
