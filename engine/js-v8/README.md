# scx-js-v8

V8 behind `scx::js::Runtime`. The only place V8 headers are included (as system headers, from the pinned `scx::v8` target).

- `platform.cc`: V8's platform is started once per process under a mutex and refused a second time after `shutdown_platform()` (V8 cannot restart). `SCX_TRACE_STARTUP` marks: `v8_init_start`, `v8_init_done`, `v8_isolate_created`, `v8_context_created`.
- `v8_runtime.cc`: one isolate per runtime, optionally restored from a startup snapshot or code cache (D-47: `snapshot.cc` builds them, `blob_format.*` wraps them in a checked header, `startup_image.*` reads and writes the files), explicit microtask policy, ArrayBuffers over native memory through a `v8::BackingStore` with a no-op deleter, exceptions turned into `std::expected` errors with message and stack, out of memory and fatal errors print one JSON line and exit with status 70.
- `backend_v8.cc`: the `scx::js::backend` functions (`engine/js/include/scx/js/backend.h`) over this runtime, so executables link either engine without naming it. `scx-js-run` lives in `engine/js-run` and runs on whichever backend the build has.

Pointer compression is on in the pinned build, so the target defines `V8_COMPRESS_POINTERS` and `V8_COMPRESS_POINTERS_IN_SHARED_CAGE`. A header that disagrees with the library corrupts objects without any error.

## Startup images (M4b)

`scx-js-snapshot snapshot|code-cache --script FILE --out FILE` (CMake runs it after the bundle) turns the shared runtime script (`scx-solid-runtime.js`: Solid and the `@scx/solid` renderer, nothing that needs the host) into `scx-solid-runtime.snapshot` and `.codecache` beside the bundles. The runtime restores them when `SCX_JS_STARTUP` is `snapshot` (default) or `code-cache`; with `none`, a missing file, or a file it refuses, it evaluates the script as before, and a refused file prints one `startup_image_refused` warning line. The 13 failures and their E2E cases (`tools/e2e/snapshot.test.ts`) are listed in `include/scx/js_v8/snapshot.h`. JavaScriptCore has no startup image and ignores all of this.
