# scx-js-v8

V8 behind `scx::js::Runtime`. The only place V8 headers are included (as system headers, from the pinned `scx::v8` target).

- `platform.cc`: V8's platform is started once per process under a mutex and refused a second time after `shutdown_platform()` (V8 cannot restart). `SCX_TRACE_STARTUP` marks: `v8_init_start`, `v8_init_done`, `v8_isolate_created`, `v8_context_created`.
- `v8_runtime.cc`: one isolate per runtime, created plain (D-56 removed the startup snapshot and code cache), explicit microtask policy, ArrayBuffers over native memory through a `v8::BackingStore` with a no-op deleter, exceptions turned into `std::expected` errors with message and stack, out of memory and fatal errors print one JSON line and exit with status 70.
- `backend_v8.cc`: the `scx::js::backend` functions (`engine/js/include/scx/js/backend.h`) over this runtime, so executables link either engine without naming it. `scx-js-run` lives in `engine/js-run` and runs on whichever backend the build has.

Pointer compression is on in the pinned build, so the target defines `V8_COMPRESS_POINTERS` and `V8_COMPRESS_POINTERS_IN_SHARED_CAGE`. A header that disagrees with the library corrupts objects without any error.
