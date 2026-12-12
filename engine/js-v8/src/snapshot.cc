#include "scx/js_v8/snapshot.h"

#include <v8.h>

#include <array>
#include <chrono>
#include <cstring>
#include <format>
#include <memory>
#include <vector>

#include "platform.h"
#include "startup_image.h"

namespace scx::js_v8 {

namespace {

using Clock = std::chrono::steady_clock;

/** Globals the host installs after restoring; none may exist in the saved context. */
constexpr std::array<std::string_view, 5> kHostGlobals{
    "__scx_host", "scxLaunch", "scxApp", "__scx_frame", "queueMicrotask",
};

constexpr std::size_t kProbeBytes = 16;
constexpr std::uint8_t kProbeFill = 0xAB;
constexpr std::uint8_t kProbeWrite = 0xCD;

std::unexpected<js::Error> refuse(std::string message) {
  return std::unexpected(js::Error{.message = std::move(message)});
}

double milliseconds_since(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

std::string utf8_of(::v8::Isolate* isolate, ::v8::Local<::v8::Value> value) {
  const ::v8::String::Utf8Value text(isolate, value);

  return *text != nullptr ? std::string(*text, static_cast<std::size_t>(text.length())) : "";
}

::v8::Local<::v8::String> string_of(::v8::Isolate* isolate, std::string_view text) {
  return ::v8::String::NewFromUtf8(isolate, text.data(), ::v8::NewStringType::kNormal,
                                   static_cast<int>(text.size()))
      .ToLocalChecked();
}

std::string failure_of(::v8::Isolate* isolate, ::v8::Local<::v8::Context> context,
                       const ::v8::TryCatch& catcher) {
  std::string text = utf8_of(isolate, catcher.Exception());

  if (const ::v8::Local<::v8::Message> message = catcher.Message(); !message.IsEmpty()) {
    text += std::format(" ({}:{})", utf8_of(isolate, message->GetScriptResourceName()),
                        message->GetLineNumber(context).FromMaybe(0));
  }

  return text;
}

/** Compiles and runs the script; the text of what went wrong, or empty. */
std::string run_script(::v8::Isolate* isolate, ::v8::Local<::v8::Context> context,
                       std::string_view source, std::string_view name, bool eager) {
  const ::v8::TryCatch catcher(isolate);
  const ::v8::ScriptOrigin origin(string_of(isolate, name));
  ::v8::ScriptCompiler::Source compiled(string_of(isolate, source), origin);
  ::v8::Local<::v8::Script> script;
  ::v8::Local<::v8::Value> ignored;

  const auto options =
      eager ? ::v8::ScriptCompiler::kEagerCompile : ::v8::ScriptCompiler::kNoCompileOptions;

  if (!::v8::ScriptCompiler::Compile(context, &compiled, options).ToLocal(&script) ||
      !script->Run(context).ToLocal(&ignored)) {
    return failure_of(isolate, context, catcher);
  }

  return "";
}

/** The first host-owned global found on the context, or empty. */
std::string find_host_global(::v8::Isolate* isolate, ::v8::Local<::v8::Context> context) {
  for (const std::string_view name : kHostGlobals) {
    if (context->Global()->Has(context, string_of(isolate, name)).FromMaybe(false)) {
      return std::string(name);
    }
  }

  return "";
}

void unregistered_callback(const ::v8::FunctionCallbackInfo<::v8::Value>& /*info*/) {}

/** What a probe adds to the context before it is saved. */
void add_probe(::v8::Isolate* isolate, ::v8::Local<::v8::Context> context, SnapshotProbe probe,
               std::vector<std::uint8_t>& native) {
  if (probe == SnapshotProbe::kUnregisteredReference) {
    const ::v8::Local<::v8::Function> function =
        ::v8::Function::New(context, unregistered_callback).ToLocalChecked();

    std::ignore = context->Global()->Set(context, string_of(isolate, "probe_function"), function);
  }

  if (probe == SnapshotProbe::kNativeBuffer) {
    native.assign(kProbeBytes, kProbeFill);

    auto store = ::v8::ArrayBuffer::NewBackingStore(native.data(), native.size(),
                                                    ::v8::BackingStore::EmptyDeleter, nullptr);

    std::ignore = context->Global()->Set(context, string_of(isolate, "native_buffer"),
                                         ::v8::ArrayBuffer::New(isolate, std::move(store)));
  }
}

/** Starts an isolate from `payload` and reads back the native-buffer probe. */
void inspect_native_buffer(const std::string& payload, std::vector<std::uint8_t>& native,
                           SnapshotReport& report) {
  const std::unique_ptr<::v8::ArrayBuffer::Allocator> allocator(
      ::v8::ArrayBuffer::Allocator::NewDefaultAllocator());

  const ::v8::StartupData data{
      .data = payload.data(),
      .raw_size = static_cast<int>(payload.size()),
  };

  ::v8::Isolate::CreateParams params;

  params.array_buffer_allocator = allocator.get();
  params.snapshot_blob = &data;
  params.external_references = external_references();
  ::v8::Isolate* isolate = ::v8::Isolate::New(params);

  {
    const ::v8::Isolate::Scope isolate_scope(isolate);
    const ::v8::HandleScope handles(isolate);
    const ::v8::Local<::v8::Context> context = ::v8::Context::New(isolate);
    const ::v8::Context::Scope context_scope(context);
    ::v8::Local<::v8::Value> found;

    if (context->Global()->Get(context, string_of(isolate, "native_buffer")).ToLocal(&found) &&
        found->IsArrayBuffer()) {
      const auto store = found.As<::v8::ArrayBuffer>()->GetBackingStore();

      // SAFETY: the restored buffer has the probe's size, which is the vector's.
      const auto* restored = static_cast<const std::uint8_t*>(store->Data());

      report.probe_copied = store->ByteLength() == native.size() && restored[0] == kProbeFill;
      native.front() = kProbeWrite;
      report.probe_aliased = restored[0] == kProbeWrite;
    }
  }

  isolate->Dispose();
}

js::Result<std::string> create_blob(const SnapshotRequest& request, const std::string& source,
                                    SnapshotReport& report) {
  const std::unique_ptr<::v8::ArrayBuffer::Allocator> allocator(
      ::v8::ArrayBuffer::Allocator::NewDefaultAllocator());

  ::v8::Isolate::CreateParams params;
  std::string failure;
  std::vector<std::uint8_t> native;

  params.array_buffer_allocator = allocator.get();
  params.external_references = external_references();
  ::v8::SnapshotCreator creator(params);
  ::v8::Isolate* isolate = creator.GetIsolate();

  {
    const ::v8::HandleScope handles(isolate);
    const ::v8::Local<::v8::Context> context = ::v8::Context::New(isolate);
    const ::v8::Context::Scope context_scope(context);
    const auto started = Clock::now();

    failure =
        run_script(isolate, context, source, request.script.filename().string(), request.eager);
    report.eval_ms = milliseconds_since(started);

    if (failure.empty()) {
      isolate->PerformMicrotaskCheckpoint();

      if (const std::string host = find_host_global(isolate, context); !host.empty()) {
        failure = "the script left the host-owned global " + host + " behind";
      }
    }

    add_probe(isolate, context, request.probe, native);
    creator.SetDefaultContext(context);
  }

  const auto created = Clock::now();

  const ::v8::StartupData data =
      creator.CreateBlob(::v8::SnapshotCreator::FunctionCodeHandling::kKeep);

  report.create_ms = milliseconds_since(created);

  if (data.data == nullptr) return refuse("V8 could not serialize the context");
  std::string payload(data.data, static_cast<std::size_t>(data.raw_size));

  delete[] data.data;

  if (!failure.empty()) return refuse(request.script.string() + ": " + failure);

  if (request.probe == SnapshotProbe::kNativeBuffer) inspect_native_buffer(payload, native, report);

  return payload;
}

}  // namespace

js::Result<SnapshotReport> build_snapshot(const SnapshotRequest& request) {
  const auto source = read_file(request.script);

  if (!source) return std::unexpected(source.error());

  if (auto started = acquire_platform(); !started) {
    return std::unexpected(std::move(started.error()));
  }

  SnapshotReport report;
  auto payload = create_blob(request, *source, report);

  release_platform();

  if (!payload) return std::unexpected(std::move(payload.error()));
  const std::string file = pack_blob(expected_identity(BlobKind::kSnapshot, *source), *payload);

  if (auto written = write_file_atomically(request.out, file); !written) {
    return std::unexpected(std::move(written.error()));
  }

  report.file_bytes = file.size();
  report.payload_bytes = payload->size();

  return report;
}

js::Result<SnapshotReport> build_code_cache(const std::filesystem::path& script,
                                            const std::filesystem::path& out) {
  const auto source = read_file(script);

  if (!source) return std::unexpected(source.error());

  if (auto started = acquire_platform(); !started) {
    return std::unexpected(std::move(started.error()));
  }

  const std::unique_ptr<::v8::ArrayBuffer::Allocator> allocator(
      ::v8::ArrayBuffer::Allocator::NewDefaultAllocator());

  ::v8::Isolate::CreateParams params;

  params.array_buffer_allocator = allocator.get();
  ::v8::Isolate* isolate = ::v8::Isolate::New(params);
  std::string payload;
  std::string failure;

  {
    const ::v8::Isolate::Scope isolate_scope(isolate);
    const ::v8::HandleScope handles(isolate);
    const ::v8::TryCatch catcher(isolate);
    const ::v8::Local<::v8::Context> context = ::v8::Context::New(isolate);
    const ::v8::Context::Scope context_scope(context);
    const ::v8::ScriptOrigin origin(string_of(isolate, script.filename().string()));
    ::v8::ScriptCompiler::Source compiled(string_of(isolate, *source), origin);
    ::v8::Local<::v8::UnboundScript> unbound;

    if (::v8::ScriptCompiler::CompileUnboundScript(isolate, &compiled,
                                                   ::v8::ScriptCompiler::kEagerCompile)
            .ToLocal(&unbound)) {
      const std::unique_ptr<::v8::ScriptCompiler::CachedData> cache(
          ::v8::ScriptCompiler::CreateCodeCache(unbound));

      // SAFETY: CachedData holds `length` bytes at `data`.
      payload.assign(reinterpret_cast<const char*>(cache->data),
                     static_cast<std::size_t>(cache->length));
    } else {
      failure = failure_of(isolate, context, catcher);
    }
  }

  isolate->Dispose();
  release_platform();

  if (!failure.empty()) return refuse(script.string() + ": " + failure);
  const std::string file = pack_blob(expected_identity(BlobKind::kCodeCache, *source), payload);

  if (auto written = write_file_atomically(out, file); !written) {
    return std::unexpected(std::move(written.error()));
  }

  return SnapshotReport{.file_bytes = file.size(), .payload_bytes = payload.size()};
}

}  // namespace scx::js_v8
