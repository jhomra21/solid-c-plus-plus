#pragma once

#include <functional>
#include <string_view>

#include "scx/js/runtime.h"

namespace scx::runtime {

/** Where console output goes: the level ("log", "info", "warn", "error") and the joined text. */
using ConsoleSink = std::function<void(std::string_view level, std::string_view text)>;

/**
 * Installs the two globals a bare engine lacks and Solid needs: `console` (log, info, warn, error,
 * debug) and `queueMicrotask`. They are written against the Runtime interface, so every backend
 * gets them. The sink is kept alive by the host functions, so it may be destroyed after the
 * runtime. Timers and `performance.now` are in timers.h.
 */
js::Result<void> install_globals(js::Runtime& runtime, ConsoleSink sink);

}  // namespace scx::runtime
