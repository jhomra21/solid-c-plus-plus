#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <deque>
#include <memory>
#include <optional>
#include <unordered_map>
#include <vector>

#include "memory_watchdog_mac.h"
#include "scx/js/backend.h"
#include "scx/js/runtime.h"

namespace scx::js_jsc {

/** Shared by a runtime and every handle it made, so a handle knows when the context is gone. */
struct Liveness {
  bool alive = true;
};

/**
 * A JS object held from native code. It is JSValueProtect'ed for as long as this lives: a
 * JSValueRef in a C++ container is invisible to JavaScriptCore's conservative stack scan, so
 * without the protection the next collection frees it (failure 13 in scx/js/runtime.h).
 */
class JscHandle final : public js::ObjectHandle {
 public:
  JscHandle(JSGlobalContextRef context, JSObjectRef object, std::uint64_t runtime_id,
            std::shared_ptr<const Liveness> liveness);
  JscHandle(const JscHandle&) = delete;
  JscHandle& operator=(const JscHandle&) = delete;
  JscHandle(JscHandle&&) = delete;
  JscHandle& operator=(JscHandle&&) = delete;
  ~JscHandle() override;

  bool alive() const override { return liveness_->alive; }
  std::uint64_t runtime_id() const override { return runtime_id_; }
  JSObjectRef object() const { return object_; }

 private:
  JSGlobalContextRef context_;
  JSObjectRef object_;
  std::uint64_t runtime_id_;
  std::shared_ptr<const Liveness> liveness_;
};

class JscRuntime final : public js::Runtime {
 public:
  static js::Result<std::unique_ptr<JscRuntime>> create(const js::backend::Options& options);

  JscRuntime(const JscRuntime&) = delete;
  JscRuntime& operator=(const JscRuntime&) = delete;
  JscRuntime(JscRuntime&&) = delete;
  JscRuntime& operator=(JscRuntime&&) = delete;
  ~JscRuntime() override;

  js::Result<js::Value> eval(std::string_view source, std::string_view source_name) override;
  js::Object global() override;
  js::Object make_object() override;
  js::Object make_function(std::string name, js::HostFunction function) override;
  js::Result<js::Object> make_array_buffer(std::span<std::byte> memory) override;
  js::Result<void> detach_array_buffer(const js::Object& buffer) override;
  js::Result<std::size_t> byte_length(const js::Object& buffer) override;
  js::Result<void> set_property(const js::Object& target, std::string_view name,
                                js::Value value) override;
  js::Result<js::Value> get_property(const js::Object& target, std::string_view name) override;
  js::Result<js::Value> call(const js::Object& function, std::span<const js::Value> args) override;
  js::Result<void> enqueue_microtask(const js::Object& function) override;
  js::Result<void> drain_microtasks() override;
  void collect_garbage() override;
  bool inspectable() const override;
  js::Result<std::string> display_string(const js::Value& value) override;

  /** Called by JavaScriptCore for a host function; `index` is its place in functions_. */
  JSValueRef invoke(std::size_t index, std::span<const JSValueRef> args, JSValueRef* exception);
  /** Called by JavaScriptCore when a promise rejects with no handler. */
  void record_rejection(JSValueRef reason);

 private:
  JscRuntime() = default;

  /** Call arguments, protected while they are built so a later allocation cannot collect them. */
  class Arguments;

  js::Result<void> init(const js::backend::Options& options);
  js::Object wrap(JSObjectRef object);
  js::Result<JSObjectRef> object_of(const js::Object& handle);
  js::Result<js::Value> from_jsc(JSValueRef value);
  js::Result<JSValueRef> to_jsc(const js::Value& value);
  JSObjectRef make_error_object(const js::Error& error);
  js::Error describe(JSValueRef exception);
  js::Error describe_plain(JSValueRef value);
  std::optional<std::string> string_property(JSObjectRef object, const char* name);
  std::optional<double> number_property(JSObjectRef object, const char* name);
  std::string location_of(JSObjectRef error);
  std::string text_of(JSValueRef value);
  js::Result<JSObjectRef> pinned_global(const char* name);
  void pin_function(JSObjectRef function, bool rejection_hook);

  std::uint64_t id_ = 0;
  std::shared_ptr<Liveness> liveness_ = std::make_shared<Liveness>();
  JSGlobalContextRef context_ = nullptr;
  JSObjectRef error_constructor_ = nullptr;
  JSObjectRef type_error_constructor_ = nullptr;
  std::deque<js::HostFunction> functions_;
  std::vector<JSObjectRef> pinned_functions_;
  // Keyed by the handle's address so object_of finds the JscHandle without a downcast.
  std::unordered_map<const js::ObjectHandle*, std::weak_ptr<JscHandle>> handles_;
  std::size_t prune_at_ = 256;
  std::deque<js::Object> microtasks_;
  std::vector<js::Error> rejections_;
  std::unique_ptr<MemoryWatchdog> watchdog_;
  bool counted_ = false;
};

/** How many runtimes are alive. */
std::size_t live_runtime_count();

/** How many times JavaScriptCore called an ArrayBuffer deallocator. */
std::size_t buffer_release_count();

}  // namespace scx::js_jsc
