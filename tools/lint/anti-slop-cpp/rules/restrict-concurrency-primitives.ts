import { diagnosticAtIndex } from "../shared/nodes.ts";
import { isRepoFile } from "../shared/repo-path.ts";
import { stdUses } from "../shared/std-uses.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "restrict-concurrency-primitives";

type Allowed = { readonly file: string; readonly decision: string };

/**
 * The files that use a thread, an atomic or a lock today, and the decision that allowed each (D-58 H). A new file is not added
 * here without a decision of its own; a file that already is may use more of the same.
 */
export const CONCURRENCY_ALLOW_LIST: readonly Allowed[] = [
  { file: "engine/core/include/scx/core/warm_clock.h", decision: "D-59: the benchmark-only warm-clock helper thread (--bench-clock warm)" },
  { file: "engine/gpu/src/renderer.cc", decision: "D-42, D-23: the GPU startup worker thread" },
  { file: "engine/gpu/src/device.h", decision: "D-42: the error and device-lost state that Dawn's callbacks write" },
  { file: "engine/gpu/src/device_common.cc", decision: "D-42: the error and device-lost state that Dawn's callbacks write" },
  { file: "engine/gpu/src/shader_cache.h", decision: "D-42: the shader cache Dawn calls from its own threads" },
  { file: "engine/gpu/src/shader_cache.cc", decision: "D-42: the shader cache Dawn calls from its own threads" },
  { file: "engine/gpu/src/frame_slots.h", decision: "D-54: the slot flags that a map callback sets" },
  { file: "engine/core/src/startup_trace.cc", decision: "D-42: startup marks written from the GPU worker" },
  { file: "engine/platform/include/scx/platform/window.h", decision: "D-40: invalidate() for the draw-on-demand loop" },
  { file: "engine/tree/include/scx/tree/live_slots.h", decision: "D-23: live slots read by the planned render thread" },
  { file: "engine/js-v8/src/platform.cc", decision: "D-43: the process-wide V8 platform" },
  { file: "engine/js-v8/src/v8_runtime.cc", decision: "D-43: runtime ids; D-61: the capped ArrayBuffer allocator's byte counter (V8 may call it from its own threads)" },
  { file: "engine/js-v8/src/watchdog.h", decision: "D-61 Q2: the dev watchdog thread, only with --dev and in E2E runs" },
  { file: "engine/js-v8/src/watchdog.cc", decision: "D-61 Q2: the dev watchdog thread, only with --dev and in E2E runs" },
  { file: "engine/js-jsc/src/jsc_runtime_mac.cc", decision: "D-44: JavaScriptCore host registry and counters" },
  { file: "engine/js-jsc/src/memory_watchdog_mac.h", decision: "D-44: the memory watchdog thread" },
  { file: "engine/js-jsc/src/memory_watchdog_mac.cc", decision: "D-44: the memory watchdog thread" },
  { file: "engine/services/src/worker_host.h", decision: "D-74: the one service thread of an app" },
  { file: "engine/services/src/worker_host_win.cc", decision: "D-74: the one service thread of an app" },
  { file: "engine/services/src/worker_host_mac.mm", decision: "D-74: the one service thread of an app" },
  { file: "engine/services/include/scx/services/outbox.h", decision: "D-74: the mutex of the answers the service thread puts in" },
  { file: "engine/services/src/outbox.cc", decision: "D-74: the mutex of the answers the service thread puts in" },
  { file: "engine/services/src/call_queue.h", decision: "D-74: the mutex of the calls the service thread takes, and the wait for a cancel" },
  { file: "engine/services/src/call_queue.cc", decision: "D-74: the mutex of the calls the service thread takes, and the wait for a cancel" },
  { file: "engine/services/lab/test_services.cc", decision: "D-74: lets a test put the steps of two threads in order (debug and sanitizer builds only)" },
  { file: "engine/services/model/baton.h", decision: "D-74: lets one thread of the service model move at a time (debug and sanitizer builds only)" },
  { file: "engine/services/model/baton.cc", decision: "D-74: lets one thread of the service model move at a time (debug and sanitizer builds only)" },
  { file: "engine/services/race-lab/main.cc", decision: "D-74: a race on purpose, to see that the thread sanitizer reports one (debug and sanitizer builds only)" },
];

/** Threads, atomics, locks and the types built on them. `std::this_thread` and `std::scoped_lock` need a mutex, which is listed. */
const PRIMITIVES = [
  "thread",
  "jthread",
  "async",
  "atomic",
  "atomic_flag",
  "atomic_ref",
  "atomic_thread_fence",
  "atomic_signal_fence",
  "mutex",
  "recursive_mutex",
  "timed_mutex",
  "recursive_timed_mutex",
  "shared_mutex",
  "shared_timed_mutex",
  "condition_variable",
  "condition_variable_any",
  "counting_semaphore",
  "binary_semaphore",
  "latch",
  "barrier",
];

function check(file: SourceFile): Diagnostic[] {
  if (CONCURRENCY_ALLOW_LIST.some((entry) => isRepoFile(file.path, entry.file))) return [];

  return stdUses(file, PRIMITIVES).map((use) =>
    diagnosticAtIndex(
      file,
      RULE,
      use.index,
      `\`std::${use.name}\` is used in a file that is not on the concurrency allow-list. A new thread, atomic or lock needs a decision in docs/decisions.md first (D-58 H); then add the file to CONCURRENCY_ALLOW_LIST in tools/lint/anti-slop-cpp/rules/restrict-concurrency-primitives.ts.`,
    ),
  );
}

/** D-58 rule H. */
export const restrictConcurrencyPrimitivesRule: CppRule = { name: RULE, check };
