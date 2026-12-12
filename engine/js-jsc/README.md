# scx-js-jsc

JavaScriptCore behind `scx::js::Runtime`, macOS only (D-26: JavaScriptCore is the comparison backend; V8 stays the shipped one unless the Phase 0 rule says otherwise). It uses the system framework's public C API and is the only place JavaScriptCore headers are included. File names end in `_mac` so the Windows lint skips them (D-33). An executable links it with `-DSCX_JS_BACKEND=jsc` (presets `mac-debug-jsc`, `mac-release-jsc`, `spike-jsc`); the library is built on every Mac build so lint sees it.

| File | What it does |
| --- | --- |
| `jsc_runtime_mac.cc` | One `JSGlobalContext` in its own context group per runtime. Values the host holds are `JSValueProtect`ed handles; call arguments are protected for the call. Host functions are `JSObjectMakeFunctionWithCallback` objects found again by function pointer. Errors: Error objects give message, `stack`, `line`, `column`; any other thrown value becomes an Error whose message names it ("non-Error exception: ..."). ArrayBuffers use `JSObjectMakeArrayBufferWithBytesNoCopy` with a deallocator that only counts. |
| `jsc_strings_mac.cc` | UTF-8 to `JSStringRef` (UTF-16) and back: refuses invalid UTF-8, keeps NUL, turns a lone surrogate into U+FFFD. `JSStringCreateWithUTF8CString` is not used because it stops at NUL. |
| `memory_watchdog_mac.cc` | The C API has no heap limit and no out-of-memory callback (`JSC_gcMaxHeapSize` and `JSC_forceRAMSize` had no effect on a 400 x 100000-element fill), so `--max-heap-mb` starts a thread that polls the process's `phys_footprint` and exits with status 70 and the same one-line JSON as V8. It limits the process, not the JS heap. |
| `backend_mac.cc` | The `scx::js::backend` functions. `SCX_INSPECTABLE=1` (or `--inspectable`) calls `JSGlobalContextSetInspectable`. |

## What the C API cannot do

- **Microtasks cannot be held back or drained by the host.** JavaScriptCore runs promise reactions itself when the outermost API call returns (WebKit's `JSLock::willReleaseLock` calls `VM::drainMicrotasks`, `Source/JavaScriptCore/runtime/JSLock.cpp`; no public or private C function drains them). After `eval` or `call` a promise chain has already run, and `drain_microtasks` returns only what queued natively. `queueMicrotask` does not exist in a bare context; `install_globals` defines it as a host function that queues to our own deque, and that deque is drained explicitly in plan frame order. Promise reactions therefore run one step earlier than on V8: when the JS handler returns, not at the drain. Inside a host function (a nested call) nothing runs until the outermost call returns. The E2E case `[microtasks-never-drain]` pins both behaviours.
- **Unhandled rejections** come from the private `JSGlobalContextSetUnhandledRejectionCallback` (exported by JavaScriptCore.tbd, declared in WebKit's `JSContextRefPrivate.h`, absent from the SDK headers). It is declared here with an `__asm__` label. If a later macOS removes it, `[unhandled-rejection]` fails.
- **Detaching an ArrayBuffer** (the sanctioned swap of the op buffers) is `ArrayBuffer.prototype.transfer(0)`; the C API has no detach. The deallocator runs on detach and when the runtime is destroyed, possibly after the host freed the memory, so it never touches the bytes.
- **Restart:** JavaScriptCore keeps no process-wide state we own, so `shutdown_platform` succeeds and a later runtime works (V8 cannot restart).
