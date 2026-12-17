#include "scx/runtime/globals.h"

#include <memory>
#include <string>

namespace scx::runtime {

using js::Error;
using js::ErrorKind;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Runtime;
using js::Value;

namespace {

Result<std::string> join_arguments(Runtime& runtime, std::span<const Value> args) {
  std::string text;

  for (const Value& arg : args) {
    auto shown = runtime.display_string(arg);

    if (!shown) return std::unexpected(std::move(shown.error()));
    text += text.empty() ? "" : " ";
    text += *shown;
  }

  return text;
}

HostFunction console_function(Runtime& runtime, std::shared_ptr<ConsoleSink> sink,
                              std::string level) {
  return [&runtime, sink = std::move(sink),
          level = std::move(level)](std::span<const Value> args) -> Result<Value> {
    auto text = join_arguments(runtime, args);

    if (!text) return std::unexpected(std::move(text.error()));
    (*sink)(level, *text);

    return Value();
  };
}

HostFunction queue_microtask_function(Runtime& runtime) {
  return [&runtime](std::span<const Value> args) -> Result<Value> {
    const Object callback = args.empty() ? nullptr : args.front().as_object();

    if (!callback) {
      return std::unexpected(Error{
          .message = "queueMicrotask expects a function",
          .kind = ErrorKind::kTypeError,
      });
    }

    if (auto queued = runtime.enqueue_microtask(callback); !queued) {
      return std::unexpected(std::move(queued.error()));
    }

    return Value();
  };
}

}  // namespace

Result<void> install_globals(Runtime& runtime, ConsoleSink sink) {
  const auto shared_sink = std::make_shared<ConsoleSink>(std::move(sink));
  const Object console = runtime.make_object();

  for (const std::string_view level : {"log", "info", "warn", "error", "debug"}) {
    const Object function = runtime.make_function(
        std::string(level), console_function(runtime, shared_sink, std::string(level)));

    if (auto set = runtime.set_property(console, level, Value::object(function)); !set) return set;
  }

  const Object global = runtime.global();

  if (auto set = runtime.set_property(global, "console", Value::object(console)); !set) return set;

  return runtime.set_property(
      global, "queueMicrotask",
      Value::object(runtime.make_function("queueMicrotask", queue_microtask_function(runtime))));
}

}  // namespace scx::runtime
