#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>

/**
 * The engine-agnostic JS interface, in the style of React Native's JSI (D-11). Nothing here names
 * V8: a backend (scx-js-v8 now, JavaScriptCore in M3b) implements `Runtime`, and the Host bridge,
 * the session and the examples talk only to this header. M3 keeps it to what the bridge needs:
 * evaluating a script, host functions, plain values, objects, and ArrayBuffers over native memory
 * that are never copied.
 *
 * Ways this can fail, written before the code (D-18). Each has a case in
 * tools/e2e/js-bridge.test.ts, which runs the real scx-js-run executable; the case name is in
 * brackets.
 *
 *  1. The V8 platform is initialized twice, or disposed while isolates are alive. The platform is
 *     one process-wide object started once under a mutex; shutdown_platform() refuses while any
 *     runtime lives, and after a shutdown no runtime can be made (V8 cannot restart), which is an
 *     error and not a crash. [platform-lifecycle]
 *  2. A script throws at top level, or a JS function that native code called throws. The backend
 *     catches it and returns an Error with the message and the stack; nothing escapes as a C++
 *     exception. [throw-top-level] [throw-in-called-function]
 *  3. A script has a syntax error. Same path: an Error with the message and the location.
 *     [syntax-error]
 *  4. A host function is called with the wrong number or type of arguments. The host function
 *     returns an Error, which the backend throws into JS as a TypeError the script can catch.
 *     [bad-arguments]
 *  5. An ArrayBuffer (or any handle) is used after its runtime died. Every handle knows whether
 *     its runtime is alive: using it is an Error, and destroying it never touches the dead isolate.
 *     [handle-after-dispose]
 *  6. The op buffer is swapped while JS holds a view over the old one. Native code swaps only
 *     through Bridge::replace_buffers, which detaches the old views first (their byteLength becomes
 *     0, which the TS writer checks and answers by asking for buffers() again). A swap that skips
 *     it is caught by the next bridge call and reported as an Error. [buffer-swap]
 *     [buffer-swap-unsanctioned]
 *  7. flushChunk (or any bridge call) is entered while the engine is applying a batch, for example
 *     from a change listener that calls into JS. The bridge refuses with an Error. [flush-reentry]
 *  8. Microtasks are queued and never run. The backend uses an explicit policy: a promise
 *     callback or queueMicrotask runs only when native code calls drain_microtasks(), which the
 *     frame does after Solid's flush and before the batch is applied. [microtasks-explicit]
 *  9. A script loops forever. Not handled in M3 (a watchdog comes later); recorded: the process
 *     does not exit by itself. [infinite-loop-recorded]
 * 10. Native code hands JS a string that is not UTF-8. Strings are checked on the way in: an
 *     Error, not a replacement character. [invalid-utf8-from-native]
 * 11. The isolate runs out of memory. Not handled in M3; recorded: V8's out-of-memory handler
 *     prints one JSON line and the process exits with status 70. [out-of-memory-recorded]
 */
namespace scx::js {

enum class ErrorKind : std::uint8_t { kError, kTypeError };

/** A failure: what went wrong and where. `stack` is empty when the backend has none. */
struct Error {
  std::string message;
  std::string stack;
  ErrorKind kind = ErrorKind::kError;
};

template <typename T>
using Result = std::expected<T, Error>;

/** A JS object, function or ArrayBuffer held from native code. The backend subclasses it. */
class ObjectHandle {
 public:
  ObjectHandle() = default;
  ObjectHandle(const ObjectHandle&) = delete;
  ObjectHandle& operator=(const ObjectHandle&) = delete;
  ObjectHandle(ObjectHandle&&) = delete;
  ObjectHandle& operator=(ObjectHandle&&) = delete;
  virtual ~ObjectHandle() = default;

  /** False once the runtime that made this handle has been destroyed. */
  virtual bool alive() const = 0;
  /** Which runtime made this handle. Ids are never reused within a process. */
  virtual std::uint64_t runtime_id() const = 0;
};

using Object = std::shared_ptr<ObjectHandle>;

/** A JS value: undefined, null, a bool, a number, a UTF-8 string or an object. */
class Value {
 public:
  enum class Kind : std::uint8_t { kUndefined, kNull, kBool, kNumber, kString, kObject };

  Value() = default;

  static Value null();
  static Value boolean(bool value);
  static Value number(double value);
  static Value string(std::string value);
  static Value object(Object value);

  Kind kind() const { return static_cast<Kind>(data_.index()); }
  std::optional<bool> as_bool() const;
  std::optional<double> as_number() const;
  /** The string, or nullptr when this is not one. */
  const std::string* as_string() const;
  /** The object, or an empty pointer when this is not one. */
  Object as_object() const;

 private:
  std::variant<std::monostate, std::nullptr_t, bool, double, std::string, Object> data_;
};

/** A native function JS can call. Return an Error to throw it into the script. */
using HostFunction = std::function<Result<Value>(std::span<const Value> args)>;

/** True when `text` is well-formed UTF-8 (no overlong forms, no surrogates). */
bool is_valid_utf8(std::string_view text);

/**
 * One JS runtime: an isolate or context with its own heap. Use it from one thread (D-23). Every
 * call that runs script returns an Error instead of throwing.
 */
class Runtime {
 public:
  Runtime() = default;
  Runtime(const Runtime&) = delete;
  Runtime& operator=(const Runtime&) = delete;
  Runtime(Runtime&&) = delete;
  Runtime& operator=(Runtime&&) = delete;
  virtual ~Runtime() = default;

  /** Runs a classic script. `source_name` appears in stacks. Does not drain microtasks. */
  virtual Result<Value> eval(std::string_view source, std::string_view source_name) = 0;

  virtual Object global() = 0;
  virtual Object make_object() = 0;
  virtual Object make_function(std::string name, HostFunction function) = 0;
  /**
   * An ArrayBuffer over `memory`, which the caller keeps alive and in place: nothing is copied
   * and nothing is freed when the buffer goes away.
   */
  virtual Result<Object> make_array_buffer(std::span<std::byte> memory) = 0;
  /** Detaches an ArrayBuffer and every view on it: their byteLength becomes 0. */
  virtual Result<void> detach_array_buffer(const Object& buffer) = 0;
  /** The byteLength of an ArrayBuffer. An Error when the runtime that made it is gone. */
  virtual Result<std::size_t> byte_length(const Object& buffer) = 0;

  virtual Result<void> set_property(const Object& target, std::string_view name, Value value) = 0;
  virtual Result<Value> get_property(const Object& target, std::string_view name) = 0;
  /** Calls a function with `this` undefined. Does not drain microtasks. */
  virtual Result<Value> call(const Object& function, std::span<const Value> args) = 0;

  /** Queues a function as a microtask, as queueMicrotask does. */
  virtual Result<void> enqueue_microtask(const Object& function) = 0;
  /**
   * Runs every queued microtask, promise reactions included. The policy is explicit: nothing runs
   * until this is called. An exception thrown inside a microtask is returned (the first one).
   */
  virtual Result<void> drain_microtasks() = 0;

  /** The text a console would print for a value. */
  virtual Result<std::string> display_string(const Value& value) = 0;
};

/** Calls the global function `name`. An Error when it is missing or not a function. */
Result<Value> call_global(Runtime& runtime, std::string_view name, std::span<const Value> args);

}  // namespace scx::js
