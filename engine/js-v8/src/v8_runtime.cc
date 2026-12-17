#include "v8_runtime.h"

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <format>
#include <functional>
#include <limits>

#include "platform.h"
#include "scx/core/startup_trace.h"

namespace scx::js_v8 {

namespace {

constexpr std::uint32_t kRuntimeSlot = 0;
constexpr std::size_t kMegabyte = std::size_t{1024} * std::size_t{1024};
constexpr int kOutOfMemoryStatus = 70;

/** The most ArrayBuffer memory a script may hold when no heap limit says otherwise. */
constexpr std::size_t kDefaultBufferCapMb = 2048;

/**
 * V8's default allocator, with a cap on one allocation and on the total. Without it a script that
 * asks for 2**45 bytes depends on what the OS's calloc does with 32 TB: on Windows it fails and V8
 * throws a RangeError, but a large reservation that the OS grants can reach a V8 CHECK that kills
 * the process with SIGTRAP (exit 133, D-44). A refused allocation is a catchable RangeError on
 * every OS (E2E [huge-array-buffer]).
 */
/** The raw memory type of V8's Allocator interface, named from the interface itself. */
using RawMemory = decltype(::v8::ArrayBuffer::Allocator::NewDefaultAllocator()->Allocate(0));

class CappedAllocator final : public ::v8::ArrayBuffer::Allocator {
 public:
  explicit CappedAllocator(std::size_t cap)
      : inner_(::v8::ArrayBuffer::Allocator::NewDefaultAllocator()), cap_(cap) {}

  RawMemory Allocate(std::size_t length) override {
    return reserve(length) ? inner_->Allocate(length) : nullptr;
  }

  RawMemory AllocateUninitialized(std::size_t length) override {
    return reserve(length) ? inner_->AllocateUninitialized(length) : nullptr;
  }

  void Free(RawMemory data, std::size_t length) override {
    inner_->Free(data, length);
    held_.fetch_sub(length);
  }

 private:
  /** Counts the bytes in, or refuses (and counts nothing) when they would pass the cap. */
  bool reserve(std::size_t length) {
    if (length > cap_) return false;
    std::size_t held = held_.load();

    while (held + length <= cap_) {
      if (held_.compare_exchange_weak(held, held + length)) return true;
    }

    return false;
  }

  std::unique_ptr<::v8::ArrayBuffer::Allocator> inner_;
  std::size_t cap_;
  std::atomic<std::size_t> held_{0};
};

std::uint64_t next_runtime_id() {
  static std::atomic<std::uint64_t> next{1};

  return next.fetch_add(1);
}

std::unexpected<js::Error> fail(std::string message, js::ErrorKind kind = js::ErrorKind::kError) {
  return std::unexpected(js::Error{.message = std::move(message), .kind = kind});
}

V8Runtime* runtime_of(::v8::Isolate* isolate) {
  // SAFETY: slot 0 holds the V8Runtime that owns this isolate, stored by init() and cleared in the
  // destructor, and V8 calls back only while the isolate is alive.
  return static_cast<V8Runtime*>(isolate->GetData(kRuntimeSlot));
}

/** V8's operator[] is unchecked, so the bound is tested here and the call goes through invoke. */
::v8::Local<::v8::Value> argument_at(const ::v8::FunctionCallbackInfo<::v8::Value>& info,
                                     int position) {
  if (position < 0 || position >= info.Length()) return ::v8::Undefined(info.GetIsolate());

  return std::invoke(&::v8::FunctionCallbackInfo<::v8::Value>::operator[], info, position);
}

void host_trampoline(const ::v8::FunctionCallbackInfo<::v8::Value>& info) {
  if (V8Runtime* runtime = runtime_of(info.GetIsolate())) runtime->invoke(info);
}

void message_listener(::v8::Local<::v8::Message> message, ::v8::Local<::v8::Value> exception) {
  if (V8Runtime* runtime = runtime_of(::v8::Isolate::GetCurrent())) {
    runtime->record_uncaught(message, exception);
  }
}

void rejection_listener(::v8::PromiseRejectMessage message) {
  if (V8Runtime* runtime = runtime_of(::v8::Isolate::GetCurrent())) {
    runtime->track_rejection(message);
  }
}

/** V8 cannot continue after these, so the process says why and exits. */
void out_of_memory(const char* location, const ::v8::OOMDetails& details) {
  const std::string report =
      std::format(R"({{"type":"fatal","kind":"out_of_memory","location":"{}","heap":{}}})"
                  "\n",
                  location != nullptr ? location : "", details.is_heap_oom);

  std::fputs(report.c_str(), stderr);
  std::fflush(stderr);
  std::_Exit(kOutOfMemoryStatus);
}

void fatal_error(const char* location, const char* message) {
  const std::string report =
      std::format(R"({{"type":"fatal","kind":"v8","location":"{}","message":"{}"}})"
                  "\n",
                  location != nullptr ? location : "", message != nullptr ? message : "");

  std::fputs(report.c_str(), stderr);
  std::fflush(stderr);
  std::_Exit(kOutOfMemoryStatus);
}

}  // namespace

js::Result<std::unique_ptr<V8Runtime>> V8Runtime::create(const RuntimeOptions& options) {
  if (auto started = acquire_platform(); !started)
    return std::unexpected(std::move(started.error()));
  std::unique_ptr<V8Runtime> runtime(new V8Runtime());

  runtime->platform_acquired_ = true;

  if (auto ready = runtime->init(options); !ready) return std::unexpected(std::move(ready.error()));

  return runtime;
}

js::Result<void> V8Runtime::init(const RuntimeOptions& options) {
  id_ = next_runtime_id();
  allocator_ = std::make_unique<CappedAllocator>(
      (options.max_heap_mb != 0 ? options.max_heap_mb : kDefaultBufferCapMb) * kMegabyte);
  ::v8::Isolate::CreateParams params;

  params.array_buffer_allocator = allocator_.get();
  params.fatal_error_callback = fatal_error;
  params.oom_error_callback = out_of_memory;

  if (options.max_heap_mb != 0) {
    params.constraints.set_max_old_generation_size_in_bytes(options.max_heap_mb * kMegabyte);
  }

  isolate_ = ::v8::Isolate::New(params);

  if (isolate_ == nullptr) return fail("V8 could not create an isolate");
  startup::mark("v8_isolate_created");
  const ::v8::Isolate::Scope isolate_scope(isolate_);
  const ::v8::HandleScope handle_scope(isolate_);

  isolate_->SetData(kRuntimeSlot, this);
  isolate_->SetMicrotasksPolicy(::v8::MicrotasksPolicy::kExplicit);
  isolate_->AddMessageListener(message_listener);
  isolate_->SetPromiseRejectCallback(rejection_listener);
  isolate_->SetOOMErrorHandler(out_of_memory);
  isolate_->SetFatalErrorHandler(fatal_error);

  context_.Reset(isolate_, ::v8::Context::New(isolate_));
  startup::mark("v8_context_created");

  if (options.watchdog_ms != 0) {
    watchdog_ =
        std::make_unique<Watchdog>(isolate_, std::chrono::milliseconds(options.watchdog_ms));
  }

  return {};
}

V8Runtime::~V8Runtime() {
  liveness_->alive = false;

  if (isolate_ != nullptr) {
    for (const auto& entry : handles_) {
      if (const std::shared_ptr<V8Handle> handle = entry.second.lock()) handle->release();
    }

    watchdog_.reset();
    rejections_.clear();
    context_.Reset();
    isolate_->SetData(kRuntimeSlot, nullptr);
    isolate_->Dispose();
  }

  if (platform_acquired_) release_platform();
}

js::Object V8Runtime::wrap(::v8::Local<::v8::Value> value) {
  auto handle = std::make_shared<V8Handle>(isolate_, value, id_, liveness_);

  if (handles_.size() >= prune_at_) {
    std::erase_if(handles_, [](const auto& entry) { return entry.second.expired(); });
    prune_at_ = std::max<std::size_t>(256, handles_.size() * 2);
  }

  handles_.insert_or_assign(handle.get(), handle);

  return handle;
}

js::Result<::v8::Local<::v8::Object>> V8Runtime::object_of(const js::Object& handle) {
  if (!handle) return fail("expected a JS object, got an empty handle", js::ErrorKind::kTypeError);

  if (!handle->alive() || handle->runtime_id() != id_) {
    return fail("the runtime that made this value is gone or is another runtime");
  }

  const auto known = handles_.find(handle.get());

  const std::shared_ptr<V8Handle> v8_handle =
      known != handles_.end() ? known->second.lock() : nullptr;

  if (!v8_handle) return fail("the handle is not one this runtime made");
  const ::v8::Local<::v8::Value> value = v8_handle->local(isolate_);

  if (!value->IsObject()) return fail("expected a JS object", js::ErrorKind::kTypeError);

  return value.As<::v8::Object>();
}

js::Result<::v8::Local<::v8::String>> V8Runtime::make_string(std::string_view text) {
  if (!js::is_valid_utf8(text)) return fail("a string given to JS is not valid UTF-8");

  if (text.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
    return fail("a string given to JS is too long");
  }

  ::v8::Local<::v8::String> made;

  if (!::v8::String::NewFromUtf8(isolate_, text.data(), ::v8::NewStringType::kNormal,
                                 static_cast<int>(text.size()))
           .ToLocal(&made)) {
    return fail("V8 could not make a string");
  }

  return made;
}

std::string V8Runtime::utf8(::v8::Local<::v8::Value> value) {
  const ::v8::String::Utf8Value text(isolate_, value);

  return *text != nullptr ? std::string(*text, static_cast<std::size_t>(text.length())) : "";
}

js::Result<js::Value> V8Runtime::from_v8(::v8::Local<::v8::Value> value) {
  if (value->IsUndefined()) return js::Value();

  if (value->IsNull()) return js::Value::null();

  if (value->IsBoolean()) return js::Value::boolean(value->IsTrue());

  if (value->IsNumber()) return js::Value::number(value.As<::v8::Number>()->Value());

  if (value->IsString()) return js::Value::string(utf8(value));

  if (value->IsObject()) return js::Value::object(wrap(value));

  return fail("a symbol or bigint cannot cross the bridge", js::ErrorKind::kTypeError);
}

js::Result<::v8::Local<::v8::Value>> V8Runtime::to_v8(const js::Value& value) {
  switch (value.kind()) {
    case js::Value::Kind::kUndefined:
      return ::v8::Undefined(isolate_);
    case js::Value::Kind::kNull:
      return ::v8::Null(isolate_);
    case js::Value::Kind::kBool:
      return ::v8::Boolean::New(isolate_, value.as_bool().value_or(false));
    case js::Value::Kind::kNumber:
      return ::v8::Number::New(isolate_, value.as_number().value_or(0));
    case js::Value::Kind::kString: {
      auto text = make_string(*value.as_string());

      if (!text) return std::unexpected(std::move(text.error()));

      return text->As<::v8::Value>();
    }
    case js::Value::Kind::kObject: {
      auto object = object_of(value.as_object());

      if (!object) return std::unexpected(std::move(object.error()));

      return object->As<::v8::Value>();
    }
  }

  return fail("unknown value kind");
}

std::string V8Runtime::stack_of(::v8::Local<::v8::Value> exception) {
  if (exception.IsEmpty() || !exception->IsObject()) return "";
  const ::v8::Local<::v8::Context> context = isolate_->GetCurrentContext();
  const ::v8::Local<::v8::String> key = ::v8::String::NewFromUtf8Literal(isolate_, "stack");
  ::v8::Local<::v8::Value> stack;

  if (!exception.As<::v8::Object>()->Get(context, key).ToLocal(&stack) || !stack->IsString()) {
    return "";
  }

  return utf8(stack);
}

js::Error V8Runtime::describe(::v8::Local<::v8::Value> exception,
                              ::v8::Local<::v8::Message> message, const std::string& stack_text) {
  const ::v8::Local<::v8::Context> context = isolate_->GetCurrentContext();
  js::Error error;

  if (!exception.IsEmpty()) {
    ::v8::Local<::v8::String> text;

    if (exception->ToString(context).ToLocal(&text)) error.message = utf8(text);
  }

  if (error.message.empty() && !message.IsEmpty()) error.message = utf8(message->Get());

  if (error.message.empty()) error.message = "script execution was terminated";
  error.stack = stack_text;

  if (!message.IsEmpty()) {
    const int line = message->GetLineNumber(context).FromMaybe(0);
    const int column = message->GetStartColumn(context).FromMaybe(0);

    const std::string where =
        std::format("{}:{}:{}", utf8(message->GetScriptResourceName()), line, column + 1);

    if (error.stack.empty()) error.stack = "    at " + where;
    error.message += " (" + where + ")";
  }

  return error;
}

void V8Runtime::record_uncaught(::v8::Local<::v8::Message> message,
                                ::v8::Local<::v8::Value> exception) {
  uncaught_.push_back(describe(exception, message, stack_of(exception)));
}

void V8Runtime::track_rejection(::v8::PromiseRejectMessage message) {
  if (message.GetEvent() == ::v8::kPromiseRejectWithNoHandler) {
    Rejection rejection;

    rejection.promise.Reset(isolate_, message.GetPromise());
    rejection.error = describe(message.GetValue(), {}, stack_of(message.GetValue()));
    rejection.error.message = "unhandled promise rejection: " + rejection.error.message;
    rejections_.push_back(std::move(rejection));

    return;
  }

  if (message.GetEvent() == ::v8::kPromiseHandlerAddedAfterReject) {
    std::erase_if(rejections_, [&message, this](const Rejection& pending) {
      return pending.promise.Get(isolate_) == message.GetPromise();
    });
  }
}

void V8Runtime::throw_error(const js::Error& error) {
  auto text = make_string(error.message);

  const ::v8::Local<::v8::String> message =
      text ? *text : ::v8::String::NewFromUtf8Literal(isolate_, "host function failed");

  const ::v8::Local<::v8::Value> exception = error.kind == js::ErrorKind::kTypeError
                                                 ? ::v8::Exception::TypeError(message)
                                                 : ::v8::Exception::Error(message);

  isolate_->ThrowException(exception);
}

void V8Runtime::invoke(const ::v8::FunctionCallbackInfo<::v8::Value>& info) {
  const auto index = static_cast<std::size_t>(info.Data().As<::v8::Integer>()->Value());
  std::vector<js::Value> args;

  for (int position = 0; position < info.Length(); ++position) {
    auto converted = from_v8(argument_at(info, position));

    if (!converted) {
      throw_error(converted.error());

      return;
    }

    args.push_back(std::move(*converted));
  }

  auto result = functions_.at(index)(args);

  if (!result) {
    throw_error(result.error());

    return;
  }

  auto returned = to_v8(*result);

  if (!returned) {
    throw_error(returned.error());

    return;
  }

  info.GetReturnValue().Set(*returned);
}

js::Object V8Runtime::global() {
  const Entered scope(isolate_, context_);

  return wrap(scope.context->Global());
}

js::Object V8Runtime::make_object() {
  const Entered scope(isolate_, context_);

  return wrap(::v8::Object::New(isolate_));
}

js::Object V8Runtime::make_function(std::string name, js::HostFunction function) {
  const Entered scope(isolate_, context_);

  functions_.push_back(std::move(function));

  const ::v8::Local<::v8::Integer> data =
      ::v8::Integer::NewFromUnsigned(isolate_, static_cast<std::uint32_t>(functions_.size() - 1));

  const ::v8::Local<::v8::Function> made =
      ::v8::Function::New(scope.context, host_trampoline, data).ToLocalChecked();

  if (auto label = make_string(name)) made->SetName(*label);

  return wrap(made);
}

js::Result<js::Object> V8Runtime::make_array_buffer(std::span<std::byte> memory) {
  const Entered scope(isolate_, context_);

  // The deleter does nothing: the engine owns this memory (plan section 2), so V8 must never free
  // it.
  auto store = ::v8::ArrayBuffer::NewBackingStore(memory.data(), memory.size(),
                                                  ::v8::BackingStore::EmptyDeleter, nullptr);

  return wrap(::v8::ArrayBuffer::New(isolate_, std::move(store)));
}

js::Result<void> V8Runtime::detach_array_buffer(const js::Object& buffer) {
  const Entered scope(isolate_, context_);
  auto object = object_of(buffer);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!(*object)->IsArrayBuffer())
    return fail("expected an ArrayBuffer", js::ErrorKind::kTypeError);
  object->As<::v8::ArrayBuffer>()->Detach();

  return {};
}

js::Result<std::size_t> V8Runtime::byte_length(const js::Object& buffer) {
  const Entered scope(isolate_, context_);
  auto object = object_of(buffer);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!(*object)->IsArrayBuffer())
    return fail("expected an ArrayBuffer", js::ErrorKind::kTypeError);

  return object->As<::v8::ArrayBuffer>()->ByteLength();
}

js::Result<void> V8Runtime::set_property(const js::Object& target, std::string_view name,
                                         js::Value value) {
  const Entered scope(isolate_, context_);
  const ::v8::TryCatch catcher(isolate_);
  auto object = object_of(target);
  auto key = make_string(name);
  auto converted = to_v8(value);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!key) return std::unexpected(std::move(key.error()));

  if (!converted) return std::unexpected(std::move(converted.error()));

  if (!(*object)->Set(scope.context, *key, *converted).FromMaybe(false)) {
    return std::unexpected(describe(catcher.Exception(), catcher.Message(), ""));
  }

  return {};
}

js::Result<js::Value> V8Runtime::get_property(const js::Object& target, std::string_view name) {
  const Entered scope(isolate_, context_);
  const ::v8::TryCatch catcher(isolate_);
  auto object = object_of(target);
  auto key = make_string(name);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!key) return std::unexpected(std::move(key.error()));
  ::v8::Local<::v8::Value> value;

  if (!(*object)->Get(scope.context, *key).ToLocal(&value)) {
    return std::unexpected(describe(catcher.Exception(), catcher.Message(), ""));
  }

  return from_v8(value);
}

js::Error V8Runtime::watchdog_error() const {
  return js::Error{
      .message = std::format(
          "script terminated: one entry into JS ran longer than {} ms (the dev watchdog, D-61)",
          watchdog_ ? watchdog_->limit().count() : 0),
  };
}

js::Result<js::Value> V8Runtime::eval(std::string_view source, std::string_view source_name) {
  const Entered scope(isolate_, context_);
  const ::v8::TryCatch catcher(isolate_);
  auto code = make_string(source);
  auto resource = make_string(source_name);

  if (!code) return std::unexpected(std::move(code.error()));

  if (!resource) return std::unexpected(std::move(resource.error()));
  const ::v8::ScriptOrigin origin(*resource);
  ::v8::ScriptCompiler::Source compiled(*code, origin);
  ::v8::Local<::v8::Script> script;
  ::v8::Local<::v8::Value> result;

  Entry entry(*this);

  if (!::v8::ScriptCompiler::Compile(scope.context, &compiled).ToLocal(&script) ||
      !script->Run(scope.context).ToLocal(&result)) {
    if (entry.finish()) return std::unexpected(watchdog_error());

    return std::unexpected(
        describe(catcher.Exception(), catcher.Message(), stack_of(catcher.Exception())));
  }

  if (entry.finish()) return std::unexpected(watchdog_error());

  return from_v8(result).value_or(js::Value());
}

js::Result<js::Value> V8Runtime::call(const js::Object& function, std::span<const js::Value> args) {
  const Entered scope(isolate_, context_);
  const ::v8::TryCatch catcher(isolate_);
  auto callee = object_of(function);

  if (!callee) return std::unexpected(std::move(callee.error()));

  if (!(*callee)->IsFunction()) return fail("expected a function", js::ErrorKind::kTypeError);
  std::vector<::v8::Local<::v8::Value>> converted;

  for (const js::Value& arg : args) {
    auto next = to_v8(arg);

    if (!next) return std::unexpected(std::move(next.error()));
    converted.push_back(*next);
  }

  ::v8::Local<::v8::Value> result;
  Entry entry(*this);

  if (!callee->As<::v8::Function>()
           ->Call(scope.context, ::v8::Undefined(isolate_), static_cast<int>(converted.size()),
                  converted.data())
           .ToLocal(&result)) {
    if (entry.finish()) return std::unexpected(watchdog_error());

    return std::unexpected(
        describe(catcher.Exception(), catcher.Message(), stack_of(catcher.Exception())));
  }

  if (entry.finish()) return std::unexpected(watchdog_error());

  return from_v8(result).value_or(js::Value());
}

js::Result<void> V8Runtime::enqueue_microtask(const js::Object& function) {
  const Entered scope(isolate_, context_);
  auto callee = object_of(function);

  if (!callee) return std::unexpected(std::move(callee.error()));

  if (!(*callee)->IsFunction()) return fail("expected a function", js::ErrorKind::kTypeError);
  scope.context->GetMicrotaskQueue()->EnqueueMicrotask(isolate_, callee->As<::v8::Function>());

  return {};
}

js::Result<void> V8Runtime::drain_microtasks() {
  const Entered scope(isolate_, context_);

  Entry entry(*this);

  isolate_->PerformMicrotaskCheckpoint();

  if (entry.finish()) {
    uncaught_.clear();
    rejections_.clear();

    return std::unexpected(watchdog_error());
  }

  if (uncaught_.empty() && rejections_.empty()) return {};
  js::Error first = uncaught_.empty() ? rejections_.front().error : uncaught_.front();

  uncaught_.clear();
  rejections_.clear();

  return std::unexpected(std::move(first));
}

void V8Runtime::collect_garbage() {
  const Entered scope(isolate_, context_);

  isolate_->LowMemoryNotification();
}

js::Result<std::string> V8Runtime::display_string(const js::Value& value) {
  switch (value.kind()) {
    case js::Value::Kind::kUndefined:
      return "undefined";
    case js::Value::Kind::kNull:
      return "null";
    case js::Value::Kind::kBool:
      return value.as_bool().value_or(false) ? "true" : "false";
    case js::Value::Kind::kNumber:
      return std::format("{}", value.as_number().value_or(0));
    case js::Value::Kind::kString:
      return *value.as_string();
    case js::Value::Kind::kObject:
      break;
  }

  const Entered scope(isolate_, context_);
  const ::v8::TryCatch catcher(isolate_);
  auto object = object_of(value.as_object());

  if (!object) return std::unexpected(std::move(object.error()));

  if ((*object)->IsFunction()) return "[Function]";
  ::v8::Local<::v8::String> text;

  if (::v8::JSON::Stringify(scope.context, *object).ToLocal(&text)) return utf8(text);

  return "[object]";
}

js::Result<std::unique_ptr<js::Runtime>> create_runtime(const RuntimeOptions& options) {
  auto runtime = V8Runtime::create(options);

  if (!runtime) return std::unexpected(std::move(runtime.error()));

  return std::unique_ptr<js::Runtime>(std::move(*runtime));
}

V8Handle::V8Handle(::v8::Isolate* isolate, ::v8::Local<::v8::Value> value, std::uint64_t runtime_id,
                   std::shared_ptr<const Liveness> liveness)
    : value_(isolate, value), runtime_id_(runtime_id), liveness_(std::move(liveness)) {}

}  // namespace scx::js_v8
