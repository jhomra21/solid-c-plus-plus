#include <CoreFoundation/CoreFoundation.h>

#include <cstdlib>
#include <string_view>

#include "jsc_runtime_mac.h"
#include "scx/js/backend.h"

namespace scx::js::backend {

namespace {

bool inspectable_requested(const Options& options) {
  const char* value = std::getenv("SCX_INSPECTABLE");

  return options.inspectable || (value != nullptr && std::string_view(value) == "1");
}

}  // namespace

std::string_view name() { return "jsc"; }

std::string version() {
  CFBundleRef bundle = CFBundleGetBundleWithIdentifier(CFSTR("com.apple.JavaScriptCore"));

  if (bundle == nullptr) return "unknown";

  const CFTypeRef value = CFBundleGetValueForInfoDictionaryKey(bundle, CFSTR("CFBundleVersion"));

  if (value == nullptr || CFGetTypeID(value) != CFStringGetTypeID()) return "unknown";
  std::string text(64, '\0');

  // SAFETY: the type was checked as CFString just above.
  const auto* const string = static_cast<CFStringRef>(value);

  if (CFStringGetCString(string, text.data(), static_cast<CFIndex>(text.size()),
                         kCFStringEncodingUTF8) == 0) {
    return "unknown";
  }

  text.resize(std::char_traits<char>::length(text.c_str()));

  return text;
}

bool can_restart() { return true; }

Result<std::unique_ptr<Runtime>> create_runtime(const Options& options) {
  Options effective = options;

  effective.inspectable = inspectable_requested(options);
  auto runtime = js_jsc::JscRuntime::create(effective);

  if (!runtime) return std::unexpected(std::move(runtime.error()));

  return std::unique_ptr<Runtime>(std::move(*runtime));
}

std::size_t live_runtimes() { return js_jsc::live_runtime_count(); }

Result<void> shutdown_platform() {
  const std::size_t live = js_jsc::live_runtime_count();

  if (live > 0) {
    return std::unexpected(Error{
        .message = "JavaScriptCore cannot be shut down while " + std::to_string(live) +
                   " runtime(s) are alive",
    });
  }

  // JavaScriptCore keeps no process-wide state we own: a context group is freed with its last
  // context.
  return {};
}

std::size_t buffer_release_calls() { return js_jsc::buffer_release_count(); }

}  // namespace scx::js::backend
