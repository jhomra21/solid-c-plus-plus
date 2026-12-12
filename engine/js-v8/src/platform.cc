#include "platform.h"

#include <libplatform/libplatform.h>
#include <v8.h>

#include <memory>
#include <mutex>

#include "scx/core/startup_trace.h"
#include "scx/js_v8/runtime.h"

namespace scx::js_v8 {

namespace {

enum class Phase : std::uint8_t { kFresh, kRunning, kDisposed };

struct State {
  std::mutex lock;
  Phase phase = Phase::kFresh;
  std::unique_ptr<::v8::Platform> platform;
  std::size_t live = 0;
};

State& state() {
  static State instance;

  return instance;
}

}  // namespace

js::Result<void> acquire_platform() {
  State& current = state();
  const std::scoped_lock guard(current.lock);

  if (current.phase == Phase::kDisposed) {
    return std::unexpected(js::Error{.message = "V8 was shut down and cannot be started again"});
  }

  if (current.phase == Phase::kFresh) {
    startup::mark("v8_init_start");
    current.platform = ::v8::platform::NewDefaultPlatform();
    ::v8::V8::InitializePlatform(current.platform.get());
    ::v8::V8::Initialize();
    current.phase = Phase::kRunning;
    startup::mark("v8_init_done");
  }

  ++current.live;

  return {};
}

void release_platform() {
  State& current = state();
  const std::scoped_lock guard(current.lock);

  if (current.live > 0) --current.live;
}

std::size_t live_runtimes() {
  State& current = state();
  const std::scoped_lock guard(current.lock);

  return current.live;
}

js::Result<void> shutdown_platform() {
  State& current = state();
  const std::scoped_lock guard(current.lock);

  if (current.live > 0) {
    std::string message = "V8 cannot be shut down while ";

    message += std::to_string(current.live) + " runtime(s) are alive";

    return std::unexpected(js::Error{.message = std::move(message)});
  }

  if (current.phase != Phase::kRunning) return {};
  ::v8::V8::Dispose();
  ::v8::V8::DisposePlatform();
  current.platform.reset();
  current.phase = Phase::kDisposed;

  return {};
}

std::string_view v8_version() { return ::v8::V8::GetVersion(); }

}  // namespace scx::js_v8
