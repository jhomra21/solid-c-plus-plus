#pragma once

#include <cstddef>
#include <expected>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/js/runtime.h"
#include "scx/js_host/session.h"
#include "scx/tree/document.h"

namespace scx::js_app {

struct AppOptions {
  /** The bundle script (one file, made by packages/solid/bundle.ts). */
  std::filesystem::path bundle;
  std::size_t op_words = tree::kDefaultOpWords;
  std::size_t string_bytes = tree::kDefaultStringBytes;
  /** Launch options JS reads from `globalThis.scxLaunch`: strings and numbers. */
  std::vector<std::pair<std::string, js::Value>> launch;
  /** Printed before every message the app writes to stderr, such as "scx-hello-solid". */
  std::string name;
};

/**
 * A JS app on a Document, for the examples: a V8 runtime, the Host bridge and the frame order of
 * plan section 2. The window and the font are the caller's, handed over by two callbacks, so the
 * same code runs headless and in a window.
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

  /** Reads and evaluates the bundle, then applies what it committed. False when it cannot be read.
   */
  bool load(std::string& error);

  /** Calls `globalThis.<path>`, a dotted name such as "scxApp.update", then drains and applies. */
  void call(std::string_view path);

  /** The start of a frame: Solid's flush, the microtask drain, the batch applied. */
  void pump();

  std::size_t error_count() const;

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
};

}  // namespace scx::js_app
