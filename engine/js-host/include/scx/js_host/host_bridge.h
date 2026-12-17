#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <span>
#include <string_view>
#include <vector>

#include "scx/js/runtime.h"
#include "scx/runtime/globals.h"
#include "scx/tree/document.h"

namespace scx::js_host {
using js::Error;
using js::ErrorKind;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Runtime;
using js::Value;
using runtime::ConsoleSink;

/** What the bridge needs from the app that owns the window and the frame loop. */
struct BridgeHooks {
  /** Applies the committed ops and lays the tree out, so a read sees the current tree. */
  std::function<void()> sync;
  /** Asks for a frame: the window's invalidate(), so JS changes get drawn. */
  std::function<void()> request_frame;
};

/** The name of the global object the bridge installs. */
inline constexpr std::string_view kHostGlobal = "__scx_host";

/** The size of the scratch Float64Array that reads write their results into. */
inline constexpr std::size_t kScratchDoubles = 16;

/**
 * The five-function Host of plan section 2, exposed to JS as `globalThis.__scx_host`:
 *
 *   buffers()        { ops: ArrayBuffer, strings: ArrayBuffer, scratch: ArrayBuffer, version }
 *   flushChunk()     moves the written ops into a pending chunk and empties the buffer; true or
 * false requestFrame()   hooks.request_frame measure(id)      the node's rect in window coordinates
 * into scratch[0..3]; 1, or 0 when the id is not a live node onDispatch(fn)   keeps the event
 * callback; events themselves arrive in Phase 2
 *
 * JS writes ops into the same buffers the C++ OpWriter uses and the app applies them with
 * Document::apply(): one mutation path. The bridge never applies a batch itself, except through
 * hooks.sync for a read.
 *
 * Ways the bridge can fail (items 6 and 7 of the list in runtime.h, with the checks here):
 *  - A view of the op buffer outlives the buffer: replace_buffers() detaches the JS views first,
 *    and every call compares the buffer's address and size with what JS was given.
 *  - A call arrives while another is running (a change listener that calls JS, which calls
 *    flushChunk): refused with an Error, so no state is touched twice.
 *  - The document dies before the bridge: release() detaches every view, and runs from the
 *    destructor, so JS can never read freed memory (it reads length 0).
 * Declare the bridge after the document and the runtime so it is destroyed first.
 */
class HostBridge {
 public:
  static Result<std::unique_ptr<HostBridge>> install(Runtime& runtime, tree::Document& document,
                                                     BridgeHooks hooks);

  HostBridge(const HostBridge&) = delete;
  HostBridge& operator=(const HostBridge&) = delete;
  HostBridge(HostBridge&&) = delete;
  HostBridge& operator=(HostBridge&&) = delete;
  ~HostBridge();

  /** Detaches every buffer JS holds. Idempotent. */
  void release();

  /**
   * Replaces the contents (and capacity) of the document's op buffer. JS views are detached first;
   * the TS writer notices byteLength 0 and asks for buffers() again.
   */
  Result<void> replace_buffers(std::span<const std::uint32_t> words,
                               std::span<const std::uint8_t> strings);

  /**
   * Applies the committed ops, with the bridge marked busy: a call from JS that arrives meanwhile
   * (from a change listener that runs script) is refused. Native code applies through this.
   */
  tree::ApplyResult apply();

  /** Whether JS gave the bridge an onDispatch callback. Nothing calls it before Phase 2. */
  bool has_dispatch() const { return dispatch_ != nullptr; }

 private:
  HostBridge(Runtime& runtime, tree::Document& document, BridgeHooks hooks);

  Result<void> define_all();
  using Method = Result<Value> (HostBridge::*)(std::span<const Value> args);
  using ConstMethod = Result<Value> (HostBridge::*)(std::span<const Value> args) const;

  HostFunction bind(Method method);
  HostFunction bind(ConstMethod method);
  static Result<HostBridge*> live(const std::weak_ptr<HostBridge*>& anchor);
  Result<void> check_views() const;
  Result<Value> buffers(std::span<const Value> args);
  Result<Value> flush_chunk(std::span<const Value> args);
  Result<Value> request_frame(std::span<const Value> args) const;
  Result<Value> measure(std::span<const Value> args);
  Result<Value> on_dispatch(std::span<const Value> args);
  Result<Object> view_of(std::span<std::byte> memory, Object& cache);
  void detach_views();

  Runtime* runtime_;
  tree::Document* document_;
  BridgeHooks hooks_;
  std::vector<double> scratch_;
  const std::uint32_t* words_data_ = nullptr;
  std::size_t words_size_ = 0;
  const std::uint8_t* strings_data_ = nullptr;
  std::size_t strings_size_ = 0;
  Object ops_view_;
  Object strings_view_;
  Object scratch_view_;
  Object dispatch_;
  bool busy_ = false;
  /** Host functions hold a weak copy, so a call after the bridge is destroyed is an Error. */
  std::shared_ptr<HostBridge*> anchor_;
};

}  // namespace scx::js_host
