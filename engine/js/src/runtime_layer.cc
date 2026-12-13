#include "scx/js/runtime_layer.h"

#include <fstream>
#include <iterator>

#include "scx/core/startup_trace.h"

namespace scx::js {

Result<RuntimeLayer> open_runtime_layer(const std::filesystem::path& script) {
  std::ifstream file(script, std::ios::binary);

  if (!file) {
    return std::unexpected(Error{.message = "cannot read " + script.string()});
  }

  RuntimeLayer layer;

  layer.source.assign(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
  layer.name = script.filename().string();

  return layer;
}

Result<void> load_runtime_layer(Runtime& runtime, const RuntimeLayer& layer) {
  startup::mark("js_runtime_layer_start");
  auto loaded = runtime.eval(layer.source, layer.name);

  startup::mark("js_runtime_layer_done");

  if (!loaded) return std::unexpected(std::move(loaded.error()));

  return {};
}

}  // namespace scx::js
