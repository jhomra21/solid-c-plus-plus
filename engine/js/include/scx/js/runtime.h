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
 * V8: a backend (scx-js-v8, and scx-js-jsc on macOS) implements `Runtime`, and the Host bridge,
 * the session and the examples talk only to this header. M3 keeps it to what the bridge needs:
 * evaluating a script, host functions, plain values, objects, and ArrayBuffers over native memory
 * that are never copied.
 *
 * Ways this can fail, written before the code (D-18). Each has a case in
 * tools/e2e/js-bridge.test.ts, which runs the real scx-js-run executable on every backend this
 * machine has (V8, and JavaScriptCore on macOS); the case name is in brackets.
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
 *  9. A script loops forever. V8 has the dev watchdog (D-61 Q2, Options::watchdog_ms): one thread
 *     that ends one entry into JS (a script, a call, a microtask drain) after the limit, with an
 *     Error, and the runtime goes on and works for the next entry. It is on only with --dev and in
 *     the E2E runs. JavaScriptCore has no watchdog (only its footprint watchdog, item 11): a loop
 *     there is still recorded, not handled, and the process does not exit by itself.
 *     [infinite-loop]
 * 10. Native code hands JS a string that is not UTF-8. Strings are checked on the way in: an
 *     Error, not a replacement character. [invalid-utf8-from-native]
 * 11. The isolate runs out of memory. Not handled in M3; recorded: V8's out-of-memory handler
 *     prints one JSON line and the process exits with status 70. JavaScriptCore has no handler:
 *     one oversized allocation is a catchable RangeError, and running out of address space aborts
 *     the process. Its backend therefore watches the process footprint and exits with the same
 *     JSON line and status 70 once the heap has grown by max_heap_mb. [out-of-memory-recorded]
 *
 * Added with the JavaScriptCore backend (M3b), written before its code. Each runs on every
 * backend, because the interface has to hold on both.
 *
 * 12. A script throws something that is not an Error: a string, a plain object, null, undefined, a
 *     Symbol. JavaScriptCore's C API hands back a bare JSValueRef with no stack, no line and no
 *     message property, and converting it to a string can itself throw (a Symbol). The backend
 *     returns an Error with a message that names the value, an empty stack, and never crashes or
 *     reports an empty message. [non-error-exception]
 * 13. A native-held handle outlives a garbage collection. A JSValueRef kept in a C++ container is
 *     invisible to JavaScriptCore's conservative stack scan, so an unprotected one is collected
 *     and the next use reads freed memory; the same goes for call arguments built one at a time
 *     while a later allocation collects an earlier one. Every handle and every argument is
 *     JSValueProtect'ed for as long as native code holds it, unprotected exactly once, and never
 *     after its runtime died. Handles made before a forced collection still work after it, and a
 *     call with hundreds of argument strings keeps all of them. [value-lifetime]
 * 14. JavaScriptCore calls an ArrayBuffer's deallocator when it detaches or collects the buffer,
 *     possibly after the engine's memory has been freed, and possibly while the runtime is being
 *     destroyed. The deallocator must therefore never read or write that memory, free it, or call
 *     into the runtime: it only counts the call. A buffer over memory that is already freed, then
 *     a runtime destroyed, must exit cleanly and show the deallocator ran.
 * [buffer-release-after-free]
 * 15. Microtasks that never drain, or drain at the wrong time. V8 runs them only when native code
 *     asks. JavaScriptCore's C API has no such call: it runs promise reactions itself when the
 *     outermost API call returns, so they cannot be held back, and one queued while native code is
 *     nested inside a host function waits for the outermost call. queueMicrotask is native on
 *     both, so it always waits for drain_microtasks(). The backend must never lose a queued
 *     microtask, never run one in the middle of a host call, and report the first exception from
 *     a drain. [microtasks-never-drain]
 * 16. A promise rejects and nothing handles it. V8 reports it through its reject callback; for
 *     JavaScriptCore the backend installs the unhandled-rejection callback of its private C API,
 *     and the rejection has to come back from the next drain_microtasks() as an Error, not
 *     vanish. [unhandled-rejection]
 * 17. A string crosses the bridge as UTF-8 and lives in JS as UTF-16 (JavaScriptCore's JSStringRef
 *     is UTF-16 only). JSStringCreateWithUTF8CString stops at the first NUL, so a string with an
 *     embedded NUL would be cut. A character outside the Basic Multilingual Plane is two UTF-16
 *     units, and JS can hold half of one (a lone surrogate), which has no UTF-8 form and becomes
 *     U+FFFD. The backend converts both ways itself, keeps NULs, keeps surrogate pairs, replaces
 *     lone surrogates with U+FFFD, and refuses invalid UTF-8 on the way in. [string-conversion]
 *
 * Added with the Phase 2 JS limits (M2, D-61), written before the code.
 *
 * 18. A script asks for an ArrayBuffer far larger than the machine has, `new ArrayBuffer(2**45)`.
 *     On the Mac V8's default allocator reached a V8 fatal check and the process died with exit
 *     133 (SIGTRAP, D-44); Windows already gave a RangeError. The V8 backend now allocates through
 *     a capped allocator that refuses one allocation, and the sum of live ones, above the heap
 *     limit (2 GB when none is set), so the script gets a catchable RangeError on every OS, and
 *     the process is never killed by a signal. [huge-array-buffer]
 *
 * Added after a nightly tear run (tools/tear/README.md, row G2f), written before the code.
 *
 * 19. flushChunk or discardChunks lays the tree out. Both apply the batches that committed before
 *     they empty the buffer, and only a read needs a layout: one here is wasted, and it gives the
 *     app another layout history than the same app in a browser. [flush-no-layout]
 * 20. A read after a refused chunk gives an old rect. The batch before that chunk was applied by
 *     the flush, which does not lay out, so the read has to, although it must apply nothing until
 *     the writer drops the refused batch. [read-after-refused-chunk]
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

  /** Runs a full garbage collection now. Handles the host holds must survive it. */
  virtual void collect_garbage() = 0;

  /** Whether a debugger front end may attach to this runtime (JavaScriptCore: Web Inspector). */
  virtual bool inspectable() const = 0;

  /** The text a console would print for a value. */
  virtual Result<std::string> display_string(const Value& value) = 0;
};

/** Calls the global function `name`. An Error when it is missing or not a function. */
Result<Value> call_global(Runtime& runtime, std::string_view name, std::span<const Value> args);

}  // namespace scx::js
