#include "scx/js/backend.h"
#include "scx/js_v8/runtime.h"

namespace scx::js::backend {

std::string_view name() { return "v8"; }

std::string version() { return std::string(js_v8::v8_version()); }

bool can_restart() { return false; }

Result<std::unique_ptr<Runtime>> create_runtime(const Options& options) {
  return js_v8::create_runtime({
      .max_heap_mb = options.max_heap_mb,
      .startup_image = options.startup_image,
      .startup_file = options.startup_file,
      .runtime_script = options.runtime_script,
  });
}

std::size_t live_runtimes() { return js_v8::live_runtimes(); }

Result<void> shutdown_platform() { return js_v8::shutdown_platform(); }

std::size_t buffer_release_calls() { return 0; }

}  // namespace scx::js::backend
