#pragma once

#include <cstddef>
#include <memory>
#include <string>
#include <string_view>

#include "scx/js/runtime.h"

/**
 * The one JS engine this build contains (D-11, D-26). Exactly one backend library (scx-js-v8 or
 * scx-js-jsc) defines these functions, chosen at configure time with SCX_JS_BACKEND, and
 * `scx::js_backend` is the target that names it. Everything above scx-js (the examples, scx-js-app,
 * scx-js-run) calls only this header, so it runs on either engine without a change.
 */
namespace scx::js::backend {

struct Options {
  /**
   * The most the engine may grow, in megabytes; zero means no limit. V8 limits its old generation
   * and its out-of-memory handler exits with status 70. JavaScriptCore has no such limit in its C
   * API, so the backend watches the process footprint and exits with status 70 the same way.
   */
  std::size_t max_heap_mb = 0;
  /** Lets a debugger attach: Safari's Web Inspector on JavaScriptCore. Ignored by V8. */
  bool inspectable = false;
  /**
   * Ends one entry into JS (a script, a call, a microtask drain) that runs longer than this many
   * milliseconds, with an Error (D-61 Q2, the dev watchdog). Zero means no watchdog and no thread.
   * Only V8 has it; JavaScriptCore keeps its footprint watchdog and ignores this.
   */
  std::size_t watchdog_ms = 0;
};

/** "v8" or "jsc". */
std::string_view name();

/** The engine's version: V8's version string, or the JavaScriptCore framework's bundle version. */
std::string version();

/** True when create_runtime works again after shutdown_platform (JavaScriptCore); V8 cannot. */
bool can_restart();

/** A new runtime. An Error when the engine cannot start, or was shut down and cannot restart. */
Result<std::unique_ptr<Runtime>> create_runtime(const Options& options = {});

/** How many runtimes are alive in this process. */
std::size_t live_runtimes();

/** Disposes the engine's process-wide state. An Error while any runtime is alive. */
Result<void> shutdown_platform();

/**
 * How many times the engine told us it no longer needs an ArrayBuffer's memory (JavaScriptCore
 * calls the deallocator of JSObjectMakeArrayBufferWithBytesNoCopy; the callback never touches the
 * memory). V8 has no such callback to count and returns zero.
 */
std::size_t buffer_release_calls();

}  // namespace scx::js::backend
