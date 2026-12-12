#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <functional>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/js/runtime.h"
#include "scx/js/runtime_layer.h"
#include "scx/js_host/session.h"
#include "scx/tree/document.h"

namespace scx::js_app {

struct AppOptions {
  /**
   * The app script, made by `packages/solid/bundle.ts --app`: the app's own code, which expects the
   * shared runtime script (scx-solid-runtime.js) to have run first. A script made without --app
   * bundles its own Solid and works too.
   */
  std::filesystem::path bundle;
  std::size_t op_words = tree::kDefaultOpWords;
  std::size_t string_bytes = tree::kDefaultStringBytes;
  /** Launch options JS reads from `globalThis.scxLaunch`: strings and numbers. */
  std::vector<std::pair<std::string, js::Value>> launch;
  /** Printed before every message the app writes to stderr, such as "scx-hello-solid". */
  std::string name;
};

/** One benchmarked frame: the part spent in the JS engine, and the whole frame (JS, apply, layout,
 * draw). */
struct BenchFrame {
  std::int64_t js_ns = 0;
  std::int64_t frame_ns = 0;
};

/** The frames as one JSON line:
 * {"type":"bench","backend":..,"version":..,"updates":N,"jsNs":[..],"frameNs":[..]}. */
std::string bench_json(std::span<const BenchFrame> frames);

/**
 * A JS app on a Document, for the examples: a JS runtime (V8 or JavaScriptCore, whichever this
 * build links), the Host bridge and the frame order of plan section 2. The window and the font are
 * the caller's, handed over by two callbacks, so the same code runs headless and in a window.
 *
 * Every problem JS causes (a throw, a rejected promise, a batch the decoder refuses) is printed to
 * stderr as one JSON line and counted. The tree stays what the last good batch made it, and the
 * app goes on drawing it. The caller turns error_count() into the exit status.
 *
 * Use it from one thread (D-23).
 */
class JsApp {
 public:
  static std::expected<std::unique_ptr<JsApp>, std::string> create(AppOptions options);

  JsApp(const JsApp&) = delete;
  JsApp& operator=(const JsApp&) = delete;
  JsApp(JsApp&&) = delete;
  JsApp& operator=(JsApp&&) = delete;
  ~JsApp();

  tree::Document& document() { return document_; }

  /** What JS's requestFrame() calls: the window's invalidate(). */
  void set_frame_requester(std::function<void()> requester) {
    frame_requester_ = std::move(requester);
  }
  /** What a JS read calls before it looks at the tree: apply, then lay out at the window's size. */
  void set_layout_sync(std::function<void()> sync) { layout_sync_ = std::move(sync); }

  /**
   * Reads and evaluates the app script, then applies what it committed. False when it cannot be
   * read. The shared runtime script (Solid and the renderer) is already in the runtime by then:
   * create() restored it from a startup image or evaluated it.
   */
  bool load(std::string& error);

  /** Calls `globalThis.<path>`, a dotted name such as "scxApp.update", then drains and applies. */
  void call(std::string_view path);

  /** The start of a frame: Solid's flush, the microtask drain, the batch applied. */
  void pump();

  /**
   * Benchmark: calls `path` `count` times, one call per frame, running `draw_frame` after each
   * call, and returns the JS time and the whole time of every frame. The JS time is the time inside
   * the engine: the handler, Solid's flush, the microtask drain. Applying the batch is not in it.
   */
  std::vector<BenchFrame> bench_updates(std::string_view path, std::size_t count,
                                        const std::function<void()>& draw_frame);

  std::size_t error_count() const;

  /** Time inside the JS engine so far: calls made by call(), scripts, the frame hook, drains. */
  std::chrono::nanoseconds js_time() const { return session_->js_time() + call_time_; }
  /** Entries into the JS engine so far; see Session::js_entries(). */
  std::uint64_t js_entries() const { return session_->js_entries() + call_entries_; }

 private:
  JsApp(AppOptions options, std::unique_ptr<js::Runtime> runtime);

  void print_reports();
  AppOptions options_;
  std::unique_ptr<js::Runtime> runtime_;
  tree::Document document_;
  std::function<void()> frame_requester_;
  std::function<void()> layout_sync_;
  std::unique_ptr<js_host::Session> session_;
  std::size_t call_errors_ = 0;
  std::chrono::nanoseconds call_time_{0};
  std::uint64_t call_entries_ = 0;
};

}  // namespace scx::js_app
