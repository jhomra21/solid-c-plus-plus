#pragma once

#include <v8.h>

#include <deque>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "scx/js/runtime.h"
#include "scx/js_v8/runtime.h"

namespace scx::js_v8 {

/** Shared by a runtime and every handle it made, so a handle knows when the isolate is gone. */
struct Liveness {
  bool alive = true;
};

/** A JS value held from native code. Only this backend makes or reads these. */
class V8Handle final : public js::ObjectHandle {
 public:
  V8Handle(::v8::Isolate* isolate, ::v8::Local<::v8::Value> value, std::uint64_t runtime_id,
           std::shared_ptr<const Liveness> liveness);
  V8Handle(const V8Handle&) = delete;
  V8Handle& operator=(const V8Handle&) = delete;
  V8Handle(V8Handle&&) = delete;
  V8Handle& operator=(V8Handle&&) = delete;
  ~V8Handle() override = default;

  bool alive() const override { return liveness_->alive; }
  std::uint64_t runtime_id() const override { return runtime_id_; }
  ::v8::Local<::v8::Value> local(::v8::Isolate* isolate) const { return value_.Get(isolate); }
  /** Drops the V8 reference. The runtime calls it for every live handle before the isolate dies. */
  void release() { value_.Reset(); }

 private:
  ::v8::Global<::v8::Value> value_;
  std::uint64_t runtime_id_;
  std::shared_ptr<const Liveness> liveness_;
};

class V8Runtime final : public js::Runtime {
 public:
  static js::Result<std::unique_ptr<V8Runtime>> create(const RuntimeOptions& options);

  V8Runtime(const V8Runtime&) = delete;
  V8Runtime& operator=(const V8Runtime&) = delete;
  V8Runtime(V8Runtime&&) = delete;
  V8Runtime& operator=(V8Runtime&&) = delete;
  ~V8Runtime() override;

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
  js::Result<js::Value> load_runtime_script(std::string_view source,
                                            std::string_view source_name) override;
  js::StartupOutcome startup_outcome() const override { return outcome_; }
  void collect_garbage() override;
  bool inspectable() const override { return false; }
  js::Result<std::string> display_string(const js::Value& value) override;

  /** Called by V8 for a host function; the callback data is its index in functions_. */
  void invoke(const ::v8::FunctionCallbackInfo<::v8::Value>& info);
  /** Called by V8 for an exception no JS code caught (a microtask threw). */
  void record_uncaught(::v8::Local<::v8::Message> message, ::v8::Local<::v8::Value> exception);
  /** Called by V8 when a promise is rejected with no handler, and when one is added later. */
  void track_rejection(::v8::PromiseRejectMessage message);

 private:
  V8Runtime() = default;

  /** The scopes every call into V8 needs, in the order V8 wants them. */
  struct Entered {
    Entered(::v8::Isolate* isolate, const ::v8::Global<::v8::Context>& context)
        : isolate_scope(isolate),
          handle_scope(isolate),
          context(context.Get(isolate)),
          context_scope(this->context) {}

    ::v8::Isolate::Scope isolate_scope;
    ::v8::HandleScope handle_scope;
    ::v8::Local<::v8::Context> context;
    ::v8::Context::Scope context_scope;
  };

  struct Rejection {
    ::v8::Global<::v8::Promise> promise;
    js::Error error;
  };

  js::Result<void> init(const RuntimeOptions& options);
  /** Reads, checks and (for a snapshot) hands V8 the startup image; records what became of it. */
  void choose_startup_image(const RuntimeOptions& options, ::v8::Isolate::CreateParams& params);
  js::Result<js::Value> run_script(std::string_view source, std::string_view source_name,
                                   std::unique_ptr<::v8::ScriptCompiler::CachedData> cached);
  js::Object wrap(::v8::Local<::v8::Value> value);
  js::Result<::v8::Local<::v8::Object>> object_of(const js::Object& handle);
  js::Result<::v8::Local<::v8::String>> make_string(std::string_view text);
  js::Result<js::Value> from_v8(::v8::Local<::v8::Value> value);
  js::Result<::v8::Local<::v8::Value>> to_v8(const js::Value& value);
  js::Error describe(::v8::Local<::v8::Value> exception, ::v8::Local<::v8::Message> message,
                     const std::string& stack_text);
  std::string stack_of(::v8::Local<::v8::Value> exception);
  std::string utf8(::v8::Local<::v8::Value> value);
  void throw_error(const js::Error& error);

  std::uint64_t id_ = 0;
  std::shared_ptr<Liveness> liveness_ = std::make_shared<Liveness>();
  std::unique_ptr<::v8::ArrayBuffer::Allocator> allocator_;
  ::v8::Isolate* isolate_ = nullptr;
  ::v8::Global<::v8::Context> context_;
  std::deque<js::HostFunction> functions_;
  // Keyed by the handle's address so object_of finds the V8Handle without a downcast.
  std::unordered_map<const js::ObjectHandle*, std::weak_ptr<V8Handle>> handles_;
  std::size_t prune_at_ = 256;
  std::vector<js::Error> uncaught_;
  std::vector<Rejection> rejections_;
  bool platform_acquired_ = false;
  /** The snapshot file's payload, which V8 reads from for the life of the isolate. */
  std::string startup_bytes_;
  std::string_view startup_payload_;
  ::v8::StartupData startup_data_{.data = nullptr, .raw_size = 0};
  js::StartupOutcome outcome_;
};

}  // namespace scx::js_v8
