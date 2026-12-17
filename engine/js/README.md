# scx-js

The engine-agnostic JS interface, in the style of React Native's JSI (D-11). `scx/js/runtime.h` has everything the rest of the engine knows about a JS engine: `Runtime` (eval, host functions, objects, ArrayBuffers over native memory, calls, explicit microtask drain), `Value`, `Object` and `Error`. No V8 or JavaScriptCore header is included here or anywhere outside `engine/js-v8` and `engine/js-jsc`. `backend.h` is the build-time choice: the executables call `scx::js::backend::create_runtime()` and the backend library linked by `SCX_JS_BACKEND` (`v8` or, on macOS, `jsc`) answers.

`call_global` calls a global function by name. The globals a host installs on a runtime (`console`, `queueMicrotask`, the timers, `performance.now`) are in `scx-runtime` (`engine/runtime`).

The header comment of `runtime.h` lists the eighteen ways (items 12 to 17 are the JavaScriptCore-specific ones) this layer can fail, each with the name of its E2E case in `tools/e2e/js-bridge.test.ts`, which runs every case on each backend the machine has.

`runtime_layer.h` reads the shared runtime script of the Solid examples (Solid and the renderer, no app code) and evaluates it in a runtime before the host installs anything. Every backend evaluates it the same way; there is no startup snapshot or code cache (D-56).

Links only `scx::core`.
