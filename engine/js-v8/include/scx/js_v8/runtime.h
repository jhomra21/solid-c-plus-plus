#pragma once

#include <cstddef>
#include <memory>
#include <string_view>

#include "scx/js/runtime.h"

/**
 * The V8 backend of scx-js (D-11, D-29, D-36). This is the only target that includes V8 headers;
 * everything above it talks to scx::js::Runtime. The failure list is in scx/js/runtime.h.
 *
 * V8 starts once per process, on the first runtime (platform.cc), and each runtime is one isolate
 * with one context. The microtask policy is explicit: a runtime runs queued microtasks only in
 * drain_microtasks(). Pointer compression and the shared cage are on (defines come with scx::v8).
 */
namespace scx::js_v8 {

struct RuntimeOptions {
  /** The heap limit in megabytes; zero keeps V8's default. Running out kills the process. */
  std::size_t max_heap_mb = 0;
  /**
   * Ends a JS entry that runs longer than this many milliseconds with an error (the dev watchdog,
   * D-61); zero starts no thread. It also caps ArrayBuffer memory (see the allocator in
   * v8_runtime.cc), which does not depend on this option.
   */
  std::size_t watchdog_ms = 0;
};

/** A new isolate and context. An Error when V8 cannot start, or was shut down. */
js::Result<std::unique_ptr<js::Runtime>> create_runtime(const RuntimeOptions& options = {});

/** How many runtimes are alive in this process. */
std::size_t live_runtimes();

/**
 * Disposes V8. An Error while any runtime is alive. V8 cannot start again afterwards: later
 * create_runtime calls return an Error. A process normally just exits and never calls this.
 */
js::Result<void> shutdown_platform();

/** The V8 version string, such as "16.0.141.13". */
std::string_view v8_version();

}  // namespace scx::js_v8
