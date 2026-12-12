#pragma once

#include <filesystem>
#include <string>

#include "scx/js/backend.h"
#include "scx/js/runtime.h"

namespace scx::js {

/**
 * The shared runtime script of the Solid examples (Solid and the renderer, no app code) and the
 * startup image that holds it already evaluated (D-46). Apps are separate scripts that run after
 * it.
 *
 * Environment, read once by open_runtime_layer (the same style as SCX_GPU_*):
 *   SCX_JS_STARTUP=snapshot (default) | code-cache | none   which startup image to use
 *   SCX_JS_STARTUP_FILE=PATH                                 use this file instead of the default
 * one
 */
struct RuntimeLayer {
  std::string source;
  std::string name;
  StartupImageKind kind = StartupImageKind::kNone;
  std::filesystem::path file;
};

struct RuntimeLayerFiles {
  std::filesystem::path script;
  std::filesystem::path snapshot;
  std::filesystem::path code_cache;
};

/** Reads the runtime script and decides which startup image to try. An Error when the script cannot
 * be read. */
Result<RuntimeLayer> open_runtime_layer(const RuntimeLayerFiles& files);

/** `options` with the layer's startup image filled in. */
backend::Options with_layer(backend::Options options, const RuntimeLayer& layer);

/**
 * Makes the runtime hold the runtime script: nothing to do when a snapshot already carries it,
 * otherwise evaluates it (from the code cache when there is one). A refused image prints one
 * warning line to stderr, and the startup trace is tagged with what happened either way. Call it
 * before the host installs anything, so both paths run the script in the same bare context.
 */
Result<void> load_runtime_layer(Runtime& runtime, const RuntimeLayer& layer);

}  // namespace scx::js
