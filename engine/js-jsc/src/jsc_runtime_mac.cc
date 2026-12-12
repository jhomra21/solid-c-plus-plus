#include "jsc_runtime_mac.h"

#include <atomic>
#include <cmath>
#include <cstdint>
#include <format>
#include <mutex>

#include "jsc_strings_mac.h"
#include "scx/core/startup_trace.h"

// JavaScriptCore's private C API (JSContextRefPrivate.h). It is not in the SDK's headers, but the
// framework exports it (it is listed in JavaScriptCore.tbd) and WebKit's own JSContext uses it. It
// is the only way to learn that a promise was rejected with no handler.
extern "C" void set_unhandled_rejection_callback(
    JSGlobalContextRef context, JSObjectRef function,
    JSValueRef* exception) __asm__("_JSGlobalContextSetUnhandledRejectionCallback");

namespace scx::js_jsc {

namespace {

constexpr std::size_t kMegabyte = std::size_t{1024} * std::size_t{1024};

std::atomic<std::uint64_t>& next_id() {
  static std::atomic<std::uint64_t> next{1};

  return next;
}

std::atomic<std::size_t>& live_count() {
  static std::atomic<std::size_t> live{0};

  return live;
}

std::atomic<std::size_t>& release_count() {
  static std::atomic<std::size_t> released{0};

  return released;
}

std::unexpected<js::Error> fail(std::string message, js::ErrorKind kind = js::ErrorKind::kError) {
  return std::unexpected(js::Error{.message = std::move(message), .kind = kind});
}

/** JavaScriptCore's deallocator signature spells its two arguments void*. */
using OpaqueBytes = void;

/**
 * JavaScriptCore calls this when it detaches or collects an ArrayBuffer, which can be after the
 * engine freed the memory and while the runtime is being destroyed. It must not touch the bytes
 * (failure 14 in scx/js/runtime.h): it only counts.
 */
void buffer_released(OpaqueBytes* /*bytes*/, OpaqueBytes* /*context*/) {
  release_count().fetch_add(1);
}

/** A host function is told only which function object was called, so this finds its runtime. */
struct HostBinding {
  JscRuntime* runtime = nullptr;
  std::size_t index = 0;
  bool rejection_hook = false;
};

struct Registry {
  std::mutex lock;
  std::unordered_map<JSObjectRef, HostBinding> bindings;
};

Registry& registry() {
  static Registry instance;

  return instance;
}

HostBinding binding_of(JSObjectRef function) {
  Registry& current = registry();
  const std::scoped_lock guard(current.lock);
  const auto found = current.bindings.find(function);

  return found == current.bindings.end() ? HostBinding{} : found->second;
}

void bind(JSObjectRef function, HostBinding binding) {
  Registry& current = registry();
  const std::scoped_lock guard(current.lock);

  current.bindings.insert_or_assign(function, binding);
}

void unbind_all(const JscRuntime* runtime) {
  Registry& current = registry();
  const std::scoped_lock guard(current.lock);

  std::erase_if(current.bindings,
                [runtime](const auto& entry) { return entry.second.runtime == runtime; });
}

JSValueRef host_trampoline(JSContextRef context, JSObjectRef function, JSObjectRef /*self*/,
                           size_t argument_count, const JSValueRef arguments[],
                           JSValueRef* exception) {
  const HostBinding binding = binding_of(function);

  if (binding.runtime == nullptr) return JSValueMakeUndefined(context);

  return binding.runtime->invoke(binding.index, {arguments, argument_count}, exception);
}

JSValueRef rejection_trampoline(JSContextRef context, JSObjectRef function, JSObjectRef /*self*/,
                                size_t argument_count, const JSValueRef arguments[],
                                JSValueRef* /*exception*/) {
  const HostBinding binding = binding_of(function);

  // The callback is called with (promise, reason).
  if (binding.runtime != nullptr && argument_count >= 2) {
    binding.runtime->record_rejection(arguments[1]);
  }

  return JSValueMakeUndefined(context);
}

}  // namespace

std::size_t live_runtime_count() { return live_count().load(); }

std::size_t buffer_release_count() { return release_count().load(); }

JscHandle::JscHandle(JSGlobalContextRef context, JSObjectRef object, std::uint64_t runtime_id,
                     std::shared_ptr<const Liveness> liveness)
    : context_(context), object_(object), runtime_id_(runtime_id), liveness_(std::move(liveness)) {
  JSValueProtect(context_, object_);
}

JscHandle::~JscHandle() {
  if (liveness_->alive) JSValueUnprotect(context_, object_);
}

/** Protects each value it is given until it goes out of scope. */
class JscRuntime::Arguments {
 public:
  explicit Arguments(JSContextRef context) : context_(context) {}
  Arguments(const Arguments&) = delete;
  Arguments& operator=(const Arguments&) = delete;
  Arguments(Arguments&&) = delete;
  Arguments& operator=(Arguments&&) = delete;

  ~Arguments() {
    for (const JSValueRef value : values_) JSValueUnprotect(context_, value);
  }

  void add(JSValueRef value) {
    JSValueProtect(context_, value);
    values_.push_back(value);
  }

  std::span<const JSValueRef> view() const { return values_; }

 private:
  JSContextRef context_;
  std::vector<JSValueRef> values_;
};

js::Result<std::unique_ptr<JscRuntime>> JscRuntime::create(const js::backend::Options& options) {
  std::unique_ptr<JscRuntime> runtime(new JscRuntime());

  if (auto ready = runtime->init(options); !ready) {
    return std::unexpected(std::move(ready.error()));
  }

  return runtime;
}

js::Result<JSObjectRef> JscRuntime::pinned_global(const char* name) {
  const OwnedString key(JSStringCreateWithUTF8CString(name));
  JSValueRef exception = nullptr;

  JSValueRef found =
      JSObjectGetProperty(context_, JSContextGetGlobalObject(context_), key.get(), &exception);

  JSObjectRef object =
      exception == nullptr ? JSValueToObject(context_, found, &exception) : nullptr;

  if (object == nullptr) return fail(std::string("JavaScriptCore has no global ") + name);
  JSValueProtect(context_, object);

  return object;
}

void JscRuntime::pin_function(JSObjectRef function, bool rejection_hook) {
  JSValueProtect(context_, function);
  pinned_functions_.push_back(function);
  bind(function,
       {.runtime = this, .index = functions_.size() - 1, .rejection_hook = rejection_hook});
}

js::Result<void> JscRuntime::init(const js::backend::Options& options) {
  id_ = next_id().fetch_add(1);
  startup::mark("jsc_init_start");
  JSContextGroupRef group = JSContextGroupCreate();

  startup::mark("jsc_init_done");
  context_ = JSGlobalContextCreateInGroup(group, nullptr);
  JSContextGroupRelease(group);

  if (context_ == nullptr) return fail("JavaScriptCore could not create a context");
  live_count().fetch_add(1);
  counted_ = true;
  startup::mark("jsc_context_created");

  JSGlobalContextSetInspectable(context_, options.inspectable);

  const OwnedString title(JSStringCreateWithUTF8CString("scx"));

  JSGlobalContextSetName(context_, title.get());

  auto error_constructor = pinned_global("Error");
  auto type_error_constructor = pinned_global("TypeError");

  if (!error_constructor) return std::unexpected(std::move(error_constructor.error()));

  if (!type_error_constructor) return std::unexpected(std::move(type_error_constructor.error()));
  error_constructor_ = *error_constructor;
  type_error_constructor_ = *type_error_constructor;

  const OwnedString hook_name(JSStringCreateWithUTF8CString("scxUnhandledRejection"));

  JSObjectRef hook =
      JSObjectMakeFunctionWithCallback(context_, hook_name.get(), rejection_trampoline);

  JSValueRef exception = nullptr;

  pin_function(hook, true);

  set_unhandled_rejection_callback(context_, hook, &exception);

  if (options.max_heap_mb != 0) {
    watchdog_ = std::make_unique<MemoryWatchdog>(options.max_heap_mb * kMegabyte);
  }

  return {};
}

JscRuntime::~JscRuntime() {
  liveness_->alive = false;
  watchdog_.reset();
  unbind_all(this);
  microtasks_.clear();

  if (context_ != nullptr) JSGlobalContextRelease(context_);

  if (counted_) live_count().fetch_sub(1);
}

js::Object JscRuntime::wrap(JSObjectRef object) {
  auto handle = std::make_shared<JscHandle>(context_, object, id_, liveness_);

  if (handles_.size() >= prune_at_) {
    std::erase_if(handles_, [](const auto& entry) { return entry.second.expired(); });
    prune_at_ = std::max<std::size_t>(256, handles_.size() * 2);
  }

  handles_.insert_or_assign(handle.get(), handle);

  return handle;
}

js::Result<JSObjectRef> JscRuntime::object_of(const js::Object& handle) {
  if (!handle) return fail("expected a JS object, got an empty handle", js::ErrorKind::kTypeError);

  if (!handle->alive() || handle->runtime_id() != id_) {
    return fail("the runtime that made this value is gone or is another runtime");
  }

  const auto known = handles_.find(handle.get());

  const std::shared_ptr<JscHandle> jsc_handle =
      known != handles_.end() ? known->second.lock() : nullptr;

  if (!jsc_handle) return fail("the handle is not one this runtime made");

  return jsc_handle->object();
}

std::string JscRuntime::text_of(JSValueRef value) {
  JSValueRef exception = nullptr;
  JSStringRef copy = JSValueToStringCopy(context_, value, &exception);

  if (copy == nullptr) return "";
  const OwnedString owned(copy);

  return to_utf8(owned.get());
}

std::optional<std::string> JscRuntime::string_property(JSObjectRef object, const char* name) {
  const OwnedString key(JSStringCreateWithUTF8CString(name));
  JSValueRef exception = nullptr;
  JSValueRef value = JSObjectGetProperty(context_, object, key.get(), &exception);

  if (exception != nullptr || !JSValueIsString(context_, value)) return std::nullopt;

  return text_of(value);
}

std::optional<double> JscRuntime::number_property(JSObjectRef object, const char* name) {
  const OwnedString key(JSStringCreateWithUTF8CString(name));
  JSValueRef exception = nullptr;
  JSValueRef value = JSObjectGetProperty(context_, object, key.get(), &exception);

  if (exception != nullptr || !JSValueIsNumber(context_, value)) return std::nullopt;

  return JSValueToNumber(context_, value, &exception);
}

std::string JscRuntime::location_of(JSObjectRef error) {
  const auto url = string_property(error, "sourceURL");
  const auto line = number_property(error, "line");
  const auto column = number_property(error, "column");

  if (!url || !line) return "";
  std::string where = std::format("{}:{}", *url, static_cast<long>(*line));

  if (column) where += std::format(":{}", static_cast<long>(*column));

  return where;
}

/** A thrown value that is not an Error has no stack and no position; name what it was (failure 12).
 */
js::Error JscRuntime::describe_plain(JSValueRef value) {
  std::string shown;

  if (JSValueIsSymbol(context_, value)) {
    shown = "a Symbol";
  } else if (JSValueIsObject(context_, value)) {
    JSValueRef exception = nullptr;
    JSStringRef json = JSValueCreateJSONString(context_, value, 0, &exception);

    shown = json != nullptr ? to_utf8(OwnedString(json).get()) : "an object that has no JSON form";
  } else {
    shown = text_of(value);
  }

  return js::Error{.message = "non-Error exception: " + shown};
}

js::Error JscRuntime::describe(JSValueRef exception) {
  JSValueRef ignored = nullptr;

  const bool is_error =
      JSValueIsObject(context_, exception) &&
      JSValueIsInstanceOfConstructor(context_, exception, error_constructor_, &ignored);

  if (!is_error) return describe_plain(exception);
  JSObjectRef object = JSValueToObject(context_, exception, &ignored);
  js::Error error;

  error.message = text_of(exception);

  if (error.message.empty()) error.message = "an error whose message cannot be read";
  error.stack = string_property(object, "stack").value_or("");
  const std::string where = location_of(object);

  if (!where.empty()) {
    error.message += " (" + where + ")";

    if (error.stack.empty()) error.stack = "    at " + where;
  }

  return error;
}

void JscRuntime::record_rejection(JSValueRef reason) {
  js::Error error = describe(reason);

  error.message = "unhandled promise rejection: " + error.message;
  rejections_.push_back(std::move(error));
}

JSObjectRef JscRuntime::make_error_object(const js::Error& error) {
  JSObjectRef constructor =
      error.kind == js::ErrorKind::kTypeError ? type_error_constructor_ : error_constructor_;

  auto text = make_js_string(error.message);
  const OwnedString message(text ? *text : JSStringCreateWithUTF8CString("host function failed"));
  JSValueRef argument = JSValueMakeString(context_, message.get());
  JSValueRef exception = nullptr;

  return JSObjectCallAsConstructor(context_, constructor, 1, &argument, &exception);
}

js::Result<js::Value> JscRuntime::from_jsc(JSValueRef value) {
  switch (JSValueGetType(context_, value)) {
    case kJSTypeUndefined:
      return js::Value();
    case kJSTypeNull:
      return js::Value::null();
    case kJSTypeBoolean:
      return js::Value::boolean(JSValueToBoolean(context_, value));
    case kJSTypeNumber: {
      JSValueRef exception = nullptr;

      return js::Value::number(JSValueToNumber(context_, value, &exception));
    }
    case kJSTypeString:
      return js::Value::string(text_of(value));
    case kJSTypeObject: {
      JSValueRef exception = nullptr;

      return js::Value::object(wrap(JSValueToObject(context_, value, &exception)));
    }
    case kJSTypeSymbol:
    case kJSTypeBigInt:
      break;
  }

  return fail("a symbol or bigint cannot cross the bridge", js::ErrorKind::kTypeError);
}

js::Result<JSValueRef> JscRuntime::to_jsc(const js::Value& value) {
  switch (value.kind()) {
    case js::Value::Kind::kUndefined:
      return JSValueMakeUndefined(context_);
    case js::Value::Kind::kNull:
      return JSValueMakeNull(context_);
    case js::Value::Kind::kBool:
      return JSValueMakeBoolean(context_, value.as_bool().value_or(false));
    case js::Value::Kind::kNumber:
      return JSValueMakeNumber(context_, value.as_number().value_or(0));
    case js::Value::Kind::kString: {
      auto text = make_js_string(*value.as_string());

      if (!text) return std::unexpected(std::move(text.error()));
      const OwnedString owned(*text);

      return JSValueMakeString(context_, owned.get());
    }
    case js::Value::Kind::kObject: {
      auto object = object_of(value.as_object());

      if (!object) return std::unexpected(std::move(object.error()));

      return static_cast<JSValueRef>(*object);
    }
  }

  return fail("unknown value kind");
}

JSValueRef JscRuntime::invoke(std::size_t index, std::span<const JSValueRef> args,
                              JSValueRef* exception) {
  std::vector<js::Value> converted;

  for (const JSValueRef arg : args) {
    auto next = from_jsc(arg);

    if (!next) {
      *exception = make_error_object(next.error());

      return JSValueMakeUndefined(context_);
    }

    converted.push_back(std::move(*next));
  }

  const auto result = functions_.at(index)(converted);

  if (!result) {
    *exception = make_error_object(result.error());

    return JSValueMakeUndefined(context_);
  }

  const auto returned = to_jsc(*result);

  if (!returned) {
    *exception = make_error_object(returned.error());

    return JSValueMakeUndefined(context_);
  }

  return *returned;
}

js::Object JscRuntime::global() { return wrap(JSContextGetGlobalObject(context_)); }

js::Object JscRuntime::make_object() { return wrap(JSObjectMake(context_, nullptr, nullptr)); }

js::Object JscRuntime::make_function(std::string name, js::HostFunction function) {
  functions_.push_back(std::move(function));
  auto label = make_js_string(name);
  const OwnedString owned(label ? *label : JSStringCreateWithUTF8CString("host"));
  JSObjectRef made = JSObjectMakeFunctionWithCallback(context_, owned.get(), host_trampoline);

  // The registry is keyed by the function's address, so the function must never be collected and
  // its address reused while the key is there: it stays protected until the runtime goes.
  pin_function(made, false);

  return wrap(made);
}

js::Result<js::Object> JscRuntime::make_array_buffer(std::span<std::byte> memory) {
  JSValueRef exception = nullptr;

  // The deallocator only counts: the engine owns this memory (plan section 2), and JavaScriptCore
  // may call it after that memory is gone.
  JSObjectRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
      context_, memory.data(), memory.size(), buffer_released, nullptr, &exception);

  if (buffer == nullptr) return std::unexpected(describe(exception));

  return wrap(buffer);
}

js::Result<void> JscRuntime::detach_array_buffer(const js::Object& buffer) {
  auto object = object_of(buffer);

  if (!object) return std::unexpected(std::move(object.error()));
  JSValueRef exception = nullptr;

  if (JSValueGetTypedArrayType(context_, *object, &exception) != kJSTypedArrayTypeArrayBuffer) {
    return fail("expected an ArrayBuffer", js::ErrorKind::kTypeError);
  }

  // The C API has no detach call. ArrayBuffer.prototype.transfer(0) moves the contents to a new,
  // empty buffer and leaves the old one detached, with every view on it at length 0.
  const OwnedString key(JSStringCreateWithUTF8CString("transfer"));
  JSValueRef method = JSObjectGetProperty(context_, *object, key.get(), &exception);

  if (exception != nullptr || !JSValueIsObject(context_, method) ||
      !JSObjectIsFunction(context_, JSValueToObject(context_, method, &exception))) {
    return fail("this JavaScriptCore has no ArrayBuffer.prototype.transfer");
  }

  JSValueRef zero = JSValueMakeNumber(context_, 0);

  JSObjectCallAsFunction(context_, JSValueToObject(context_, method, &exception), *object, 1, &zero,
                         &exception);

  if (exception != nullptr) return std::unexpected(describe(exception));

  return {};
}

js::Result<std::size_t> JscRuntime::byte_length(const js::Object& buffer) {
  auto object = object_of(buffer);

  if (!object) return std::unexpected(std::move(object.error()));
  JSValueRef exception = nullptr;

  if (JSValueGetTypedArrayType(context_, *object, &exception) != kJSTypedArrayTypeArrayBuffer) {
    return fail("expected an ArrayBuffer", js::ErrorKind::kTypeError);
  }

  return JSObjectGetArrayBufferByteLength(context_, *object, &exception);
}

js::Result<void> JscRuntime::set_property(const js::Object& target, std::string_view name,
                                          js::Value value) {
  auto object = object_of(target);
  auto key = make_js_string(name);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!key) return std::unexpected(std::move(key.error()));
  const OwnedString owned_key(*key);
  auto converted = to_jsc(value);

  if (!converted) return std::unexpected(std::move(converted.error()));
  JSValueRef exception = nullptr;

  JSObjectSetProperty(context_, *object, owned_key.get(), *converted, kJSPropertyAttributeNone,
                      &exception);

  if (exception != nullptr) return std::unexpected(describe(exception));

  return {};
}

js::Result<js::Value> JscRuntime::get_property(const js::Object& target, std::string_view name) {
  auto object = object_of(target);
  auto key = make_js_string(name);

  if (!object) return std::unexpected(std::move(object.error()));

  if (!key) return std::unexpected(std::move(key.error()));
  const OwnedString owned_key(*key);
  JSValueRef exception = nullptr;
  JSValueRef value = JSObjectGetProperty(context_, *object, owned_key.get(), &exception);

  if (exception != nullptr) return std::unexpected(describe(exception));

  return from_jsc(value);
}

js::Result<js::Value> JscRuntime::eval(std::string_view source, std::string_view source_name) {
  auto code = make_js_string(source);
  auto resource = make_js_string(source_name);

  if (!code) return std::unexpected(std::move(code.error()));
  const OwnedString owned_code(*code);

  if (!resource) return std::unexpected(std::move(resource.error()));
  const OwnedString owned_resource(*resource);
  JSValueRef exception = nullptr;

  JSValueRef result =
      JSEvaluateScript(context_, owned_code.get(), nullptr, owned_resource.get(), 1, &exception);

  if (exception != nullptr) return std::unexpected(describe(exception));

  return from_jsc(result).value_or(js::Value());
}

js::Result<js::Value> JscRuntime::call(const js::Object& function,
                                       std::span<const js::Value> args) {
  auto callee = object_of(function);

  if (!callee) return std::unexpected(std::move(callee.error()));

  if (!JSObjectIsFunction(context_, *callee)) {
    return fail("expected a function", js::ErrorKind::kTypeError);
  }

  Arguments pinned(context_);

  for (const js::Value& arg : args) {
    auto next = to_jsc(arg);

    if (!next) return std::unexpected(std::move(next.error()));
    pinned.add(*next);
  }

  JSValueRef exception = nullptr;

  JSValueRef result = JSObjectCallAsFunction(context_, *callee, nullptr, pinned.view().size(),
                                             pinned.view().data(), &exception);

  if (exception != nullptr) return std::unexpected(describe(exception));

  return from_jsc(result).value_or(js::Value());
}

js::Result<void> JscRuntime::enqueue_microtask(const js::Object& function) {
  auto callee = object_of(function);

  if (!callee) return std::unexpected(std::move(callee.error()));

  if (!JSObjectIsFunction(context_, *callee)) {
    return fail("expected a function", js::ErrorKind::kTypeError);
  }

  microtasks_.push_back(function);

  return {};
}

/**
 * Failure 15 in scx/js/runtime.h. Promise reactions have already run: JavaScriptCore drains them
 * when the outermost API call returns (WebKit's JSLock::willReleaseLock calls
 * VM::drainMicrotasks), and the C API offers no way to hold that back or to call it. What this
 * drains is the queue queueMicrotask feeds, and it keeps going while those callbacks queue more.
 */
js::Result<void> JscRuntime::drain_microtasks() {
  std::optional<js::Error> first;

  while (!microtasks_.empty()) {
    const js::Object next = std::move(microtasks_.front());

    microtasks_.pop_front();

    if (auto ran = call(next, {}); !ran && !first) first = std::move(ran.error());
  }

  if (!first && !rejections_.empty()) first = rejections_.front();
  rejections_.clear();

  if (first) return std::unexpected(std::move(*first));

  return {};
}

void JscRuntime::collect_garbage() { JSGarbageCollect(context_); }

bool JscRuntime::inspectable() const { return JSGlobalContextIsInspectable(context_); }

js::Result<std::string> JscRuntime::display_string(const js::Value& value) {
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

  auto object = object_of(value.as_object());

  if (!object) return std::unexpected(std::move(object.error()));

  if (JSObjectIsFunction(context_, *object)) return "[Function]";
  JSValueRef exception = nullptr;
  JSStringRef json = JSValueCreateJSONString(context_, *object, 0, &exception);

  if (json == nullptr) return "[object]";

  return to_utf8(OwnedString(json).get());
}

}  // namespace scx::js_jsc
