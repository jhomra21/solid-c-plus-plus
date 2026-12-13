#pragma once

#include <filesystem>
#include <string>

#include "scx/js/runtime.h"

namespace scx::js {

/**
 * The shared runtime script of the Solid examples (Solid and the renderer, no app code). Apps are
 * separate scripts that run after it.
 */
struct RuntimeLayer {
  std::string source;
  std::string name;
};

/** Reads the runtime script. An Error when it cannot be read. */
Result<RuntimeLayer> open_runtime_layer(const std::filesystem::path& script);

/**
 * Evaluates the runtime script in `runtime`. Call it before the host installs anything, so the
 * script starts in a bare context.
 */
Result<void> load_runtime_layer(Runtime& runtime, const RuntimeLayer& layer);

}  // namespace scx::js
