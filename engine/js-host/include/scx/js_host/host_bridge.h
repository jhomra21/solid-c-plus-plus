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
#include "scx/services/provider.h"
#include "scx/tree/document.h"
#include "scx/tree/event_buffer.h"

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
  /** Applies the committed ops. */
  std::function<void()> apply;
  /** Lays the tree out, so a read sees current rects. Only a read calls it. */
  std::function<void()> layout;
  /** Asks for a frame: the window's invalidate(), so JS changes get drawn. */
  std::function<void()> request_frame;
  /** The app's services, which outlive the bridge. Null: every call is refused. */
  services::Provider* services = nullptr;
};

/** The name of the global object the bridge installs. */
inline constexpr std::string_view kHostGlobal = "__scx_host";

/** The size of the scratch Float64Array that reads write their results into. */
inline constexpr std::size_t kScratchDoubles = 16;

/**
 * Scratch slots besides the rect of a read (0 to 3): how many records the last dispatch dropped
 * because their node was gone (JS writes it), and 1 once the engine refused a batch (the engine
 * writes it; D-61 Q5), after which JS writes nothing more.
 */
inline constexpr std::size_t kScratchEventsDropped = 8;
inline constexpr std::size_t kScratchBroken = 9;

/**
 * The Host of plan section 2, exposed to JS as `globalThis.__scx_host`:
 *
 *   buffers()        { ops, strings, scratch, events: ArrayBuffer, version }
 *   flushChunk()     moves the written ops into a pending chunk and empties the buffer; true or
 *                    false
 *   discardChunks()  drops the pending chunks of a batch JS gave up on. It and
 *                    flushChunk() first apply the batches that committed before that one
 *   requestFrame()   hooks.request_frame
 *   measure(id)      the node's rect in window coordinates into scratch[0..3]; 1, or 0 when the id
 *                    is not a live node
 *   hitTest(x, y)    the id of the topmost node at the point, or 0
 *   onDispatch(fn)   keeps the event callback; the session calls it once per frame that has
 *                    records waiting, and it reads the `events` words itself
 *   serviceCall(id, service, method, json)
 *                    asks a service (scx/services/provider.h): 0, or a services::Refusal. An id
 *                    must be larger than the last one, or it throws a TypeError: a call that was
 *                    cancelled may still run, and its answer must find nobody
 *   serviceCancel(id)  JS no longer waits for that call
 *   onAnswers(fn)    keeps the callback for answers; the session calls it at most once per turn,
 *                    with four plain arguments for each: "answer" (or later "event"), the id, 1 or
 *                    0 for a value or a failure, and the JSON
 *
 * measure and hitTest first apply the committed ops (hooks.apply) and lay out (hooks.layout), so
 * they see every write. flushChunk and discardChunks apply and never lay out, as on WebAssembly.
 * The reads are plain host functions: the V8 Fast API variant was measured and removed (D-61 Q1).
 *
 * JS writes ops into the same buffers the C++ OpWriter uses and the app applies them with
 * Document::apply(): one mutation path. The bridge never applies a batch itself, except through
 * hooks.apply before a read, a flush or a drop.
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
                                                     tree::EventBuffer& events, BridgeHooks hooks);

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

  /** Whether JS gave the bridge an onDispatch callback. */
  bool has_dispatch() const { return dispatch_ != nullptr; }
  const Object& dispatch_callback() const { return dispatch_; }

  /** Whether take_answers() has something to do. */
  bool answers_ready() const { return services_ != nullptr && services_->ready(); }
  /** What the services have for this script since the last call, in order. */
  std::vector<services::Item> take_answers();
  /** The callback JS gave onAnswers, or null: a script that calls no service gives none. */
  const Object& answers_callback() const { return answers_; }

  /** The count JS left in scratch of records it dropped, which is set back to 0. */
  std::uint32_t take_events_dropped();
  /** Tells JS the engine refused a batch: scratch[kScratchBroken] becomes 1. */
  void mark_broken();

 private:
  HostBridge(Runtime& runtime, tree::Document& document, tree::EventBuffer& events,
             BridgeHooks hooks);

  Result<void> define_all();
  using Method = Result<Value> (HostBridge::*)(std::span<const Value> args);
  using ConstMethod = Result<Value> (HostBridge::*)(std::span<const Value> args) const;

  HostFunction bind(Method method);
  HostFunction bind(ConstMethod method);
  static Result<HostBridge*> live(const std::weak_ptr<HostBridge*>& anchor);
  Result<void> check_views() const;
  Result<Value> buffers(std::span<const Value> args);
  /** Applies the batches that committed and wait for a frame: before a read, and before the
   * writer's next batch is flushed or dropped, since the engine takes no COMMIT in a chunk and both
   * of those empty the buffer. Nothing to do once a chunk of that batch was refused, and applying
   * then would reject the batch the writer is about to drop.
   */
  void apply_committed();
  /** What a read does first. It lays out even when nothing may be applied: the flush before a
   * refused chunk applied the batches before it and left the layout to the next read or frame. */
  void prepare_read();
  Result<Value> flush_chunk(std::span<const Value> args);
  Result<Value> discard_chunks(std::span<const Value> args);
  Result<Value> request_frame(std::span<const Value> args) const;
  Result<Value> measure(std::span<const Value> args);
  Result<Value> hit_test(std::span<const Value> args);
  double measure_node(std::uint32_t id);
  double hit_at(double x, double y);
  Result<Value> on_dispatch(std::span<const Value> args);
  Result<Value> service_call(std::span<const Value> args);
  Result<Value> service_cancel(std::span<const Value> args);
  Result<Value> on_answers(std::span<const Value> args);
  Result<Object> view_of(std::span<std::byte> memory, Object& cache);
  void detach_views();

  Runtime* runtime_;
  tree::Document* document_;
  tree::EventBuffer* events_;
  BridgeHooks hooks_;
  std::vector<double> scratch_;
  const std::uint32_t* words_data_ = nullptr;
  std::size_t words_size_ = 0;
  const std::uint8_t* strings_data_ = nullptr;
  std::size_t strings_size_ = 0;
  Object ops_view_;
  Object strings_view_;
  Object scratch_view_;
  Object events_view_;
  const std::uint32_t* events_data_ = nullptr;
  Object dispatch_;
  services::Provider* services_;
  /** This script among all that the process runs: a reload makes another bridge. */
  services::SessionId service_session_ = 0;
  services::CallId last_call_ = 0;
  Object answers_;
  bool broken_ = false;
  bool busy_ = false;
  /** Host functions hold a weak copy, so a call after the bridge is destroyed is an Error. */
  std::shared_ptr<HostBridge*> anchor_;
};

}  // namespace scx::js_host
