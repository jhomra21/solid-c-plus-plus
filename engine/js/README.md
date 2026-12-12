# scx-js

The engine-agnostic JS interface, in the style of React Native's JSI (D-11). `scx/js/runtime.h` has everything the rest of the engine knows about a JS engine: `Runtime` (eval, host functions, objects, ArrayBuffers over native memory, calls, explicit microtask drain), `Value`, `Object` and `Error`. No V8 or JavaScriptCore header is included here or anywhere outside `engine/js-v8` and `engine/js-jsc`. `backend.h` is the build-time choice: the executables call `scx::js::backend::create_runtime()` and the backend library linked by `SCX_JS_BACKEND` (`v8` or, on macOS, `jsc`) answers.

`globals.h` installs `console` and `queueMicrotask` on any runtime. `call_global` calls a global function by name.

The header comment of `runtime.h` lists the seventeen ways (items 12 to 17 are the JavaScriptCore-specific ones) this layer can fail, each with the name of its E2E case in `tools/e2e/js-bridge.test.ts`, which runs every case on each backend the machine has.

`runtime_layer.h` is the engine-agnostic side of the V8 startup images (D-46): it picks the image files, asks the backend to start from them, and reports what became of them. A backend with no startup image (JavaScriptCore) ignores the request and evaluates the runtime script. Its failures are in `engine/js-v8/include/scx/js_v8/snapshot.h`.

Links only `scx::core`.
