#include "scx/js_app.h"

#include <chrono>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>

#include "scx/core/planted.h"
#include "scx/core/startup_trace.h"
#include "scx/js/backend.h"
#include "scx/js/runtime_layer.h"

namespace scx {

namespace {

std::expected<std::string, std::string> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::unexpected("cannot read " + path.string());

  return std::string(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
}

/** The object or function at a dotted path under globalThis, or the failure that stopped the walk.
 */
js::Result<std::pair<js::Object, js::Object>> resolve_path(js::Runtime& runtime,
                                                           std::string_view path) {
  js::Object owner = runtime.global();
  js::Object found = owner;
  std::istringstream parts{std::string(path)};

  for (std::string part; std::getline(parts, part, '.');) {
    const auto next = runtime.get_property(found, part);

    if (!next) return std::unexpected(next.error());
    const js::Object object = next->as_object();

    if (!object) {
      return std::unexpected(js::Error{
          .message =
              std::string(path) + " is not defined: " + part + " is not an object or function",
      });
    }

    owner = found;
    found = object;
  }

  return std::pair{owner, found};
}

}  // namespace

std::expected<std::unique_ptr<JsApp>, std::string> JsApp::create(JsAppOptions options,
                                                                 tree::Document* document,
                                                                 const Clock* clock) {
  std::unique_ptr<JsApp> app(new JsApp(std::move(options)));

  if (document != nullptr) {
    app->document_ = document;
  } else {
    app->owned_document_ =
        std::make_unique<tree::Document>(app->options_.op_words, app->options_.string_bytes);
    app->document_ = app->owned_document_.get();
  }

  if (clock == nullptr) {
    app->owned_clock_ = std::make_unique<SystemClock>();
    clock = app->owned_clock_.get();
  }

  app->clock_ = clock;

  if (auto started = app->start(*app->document_); !started) {
    return std::unexpected(std::move(started.error()));
  }

  return app;
}

std::expected<void, std::string> JsApp::start(tree::Document& document) {
  const std::string prefix = options_.name;
  auto layer = js::open_runtime_layer(SCX_SOLID_RUNTIME_PATH);

  if (!layer) return std::unexpected(prefix + ": " + layer.error().message);
  auto runtime = js::backend::create_runtime({.watchdog_ms = options_.watchdog_ms});

  if (!runtime) {
    return std::unexpected(std::string(js::backend::name()) + ": " + runtime.error().message);
  }

  // Before the host installs anything, so the script starts in a bare context.
  if (auto loaded = js::load_runtime_layer(**runtime, *layer); !loaded) {
    return std::unexpected(prefix + ": " + loaded.error().message);
  }

  runtime_ = std::move(*runtime);
  document_ = &document;

  js_host::BridgeHooks hooks{
      .apply = [this] { session_->apply_batch(); },
      .layout =
          [this] {
            if (layout_sync_) layout_sync_();
          },
      .request_frame =
          [this] {
            if (frame_requester_) frame_requester_();
          },
      .services = options_.services,
  };

  auto session = js_host::Session::create(
      *runtime_, document, std::move(hooks),
      [](std::string_view level, std::string_view text) {
        std::cerr << js_host::console_json(level, text) << '\n';
      },
      *clock_);

  if (!session) return std::unexpected(prefix + ": " + session.error().message);
  session_ = std::move(*session);

  if (!options_.launch.empty()) {
    if (auto set = session_->set_global_object("scxLaunch", options_.launch); !set) {
      return std::unexpected(prefix + ": " + set.error().message);
    }
  }

  return {};
}

JsApp::JsApp(JsAppOptions options) : options_(std::move(options)) {}

JsApp::~JsApp() = default;

bool JsApp::run_bundle(std::string& error, bool& clean) {
  auto source = read_file(options_.bundle);

  if (!source) {
    error = source.error();

    return false;
  }

  startup::mark("js_bundle_read");

  if (planted::active(planted::kReloadRunsOldBundle)) {
    if (first_source_.empty()) first_source_ = *source;
    source = first_source_;
  }

  clean = session_->load(*source, options_.bundle.filename().string());

  return true;
}

bool JsApp::load(std::string& error) {
  bool clean = false;

  if (!run_bundle(error, clean)) return false;
  print_reports();

  return true;
}

JsApp::Reload JsApp::reload(tree::Document& fresh) {
  // An editor may be replacing the file right now: look before a runtime is made for it.
  if (!std::ifstream(options_.bundle, std::ios::binary)) return Reload::kRetry;

  // The old parts stay whole until the new ones have run the bundle: the app is replaced, or not.
  std::unique_ptr<js_host::Session> old_session = std::move(session_);
  std::unique_ptr<js::Runtime> old_runtime = std::move(runtime_);
  tree::Document* old_document = document_;

  const auto keep_old = [&] {
    session_.reset();
    runtime_.reset();
    session_ = std::move(old_session);
    runtime_ = std::move(old_runtime);
    document_ = old_document;
  };

  std::string error;
  bool clean = false;

  if (auto started = start(fresh); !started) {
    std::cerr << started.error() << '\n';
    keep_old();

    return Reload::kKept;
  }

  if (!run_bundle(error, clean)) {
    keep_old();

    return Reload::kRetry;
  }

  print_reports();

  if (!clean) {
    keep_old();

    return Reload::kKept;
  }

  call_errors_ = 0;

  if (planted::active(planted::kReloadKeepsOldTimers)) {
    zombie_session_ = std::move(old_session);
    zombie_runtime_ = std::move(old_runtime);

    return Reload::kReloaded;
  }

  if (planted::active(planted::kReloadCountsOldTimers))
    carried_timers_ += old_session->pending_timers();

  // The session holds timers and records that point into the runtime: it goes first.
  old_session.reset();
  old_runtime.reset();

  return Reload::kReloaded;
}

void JsApp::call(std::string_view path) {
  const auto target = resolve_path(*runtime_, path);

  if (!target) {
    std::cerr << js_host::report_json({
                     .kind = "js_error",
                     .stage = "call:" + std::string(path),
                     .message = target.error().message,
                 })
              << '\n';
    ++call_errors_;

    return;
  }

  const auto started = std::chrono::steady_clock::now();

  ++call_entries_;
  const auto result = runtime_->call(target->second, {});

  call_time_ += std::chrono::steady_clock::now() - started;

  if (!result) {
    std::cerr << js_host::report_json({
                     .kind = "js_error",
                     .stage = "call:" + std::string(path),
                     .message = result.error().message,
                     .stack = result.error().stack,
                 })
              << '\n';
    ++call_errors_;
  }

  session_->pump();
  print_reports();
}

js_host::Dispatched JsApp::dispatch_events() {
  const js_host::Dispatched done = session_->dispatch_events();

  print_reports();

  return done;
}

void JsApp::sync() {
  session_->apply_batch();

  if (layout_sync_) layout_sync_();
  print_reports();
}

tree::ApplyResult JsApp::pump() {
  tree::ApplyResult result = session_->pump();
  print_reports();

  return result;
}

void JsApp::frame(Millis now) {
  session_->deliver_answers();

  if (const auto due = session_->next_timer(); due && *due <= now) session_->run_timers(now);

  if (zombie_session_) zombie_session_->run_timers(now);

  session_->pump_if_wanted();
  print_reports();
}

std::expected<void, std::string> JsApp::advance_virtual(VirtualClock& clock, Millis target) {
  const auto advanced = session_->advance_virtual(clock, target);

  if (zombie_session_) std::ignore = zombie_session_->advance_virtual(clock, target);

  print_reports();

  if (!advanced) return std::unexpected(advanced.error().message);

  return {};
}

std::vector<JsBenchFrame> JsApp::bench_updates(std::string_view path, std::size_t count,
                                               const std::function<void()>& draw_frame) {
  std::vector<JsBenchFrame> frames;

  frames.reserve(count);

  for (std::size_t index = 0; index < count; ++index) {
    const auto js_before = js_time();
    const auto started = std::chrono::steady_clock::now();

    call(path);
    draw_frame();
    frames.push_back({
        .js_ns = (js_time() - js_before).count(),
        .frame_ns = std::chrono::nanoseconds(std::chrono::steady_clock::now() - started).count(),
    });
  }

  return frames;
}

std::string bench_json(std::span<const JsBenchFrame> frames) {
  std::string line =
      std::format(R"({{"type":"bench","backend":"{}","version":"{}","updates":{},"jsNs":[)",
                  js::backend::name(), js::backend::version(), frames.size());

  const char* separator = "";

  for (const JsBenchFrame& frame : frames) {
    line += std::format("{}{}", separator, frame.js_ns);
    separator = ",";
  }

  line += R"(],"frameNs":[)";
  separator = "";

  for (const JsBenchFrame& frame : frames) {
    line += std::format("{}{}", separator, frame.frame_ns);
    separator = ",";
  }

  return line + "]}";
}

std::size_t JsApp::error_count() const { return call_errors_ + session_->error_count(); }

void JsApp::print_reports() {
  for (const js_host::Report& report : session_->take_reports()) {
    std::cerr << js_host::report_json(report) << '\n';
  }
}

}  // namespace scx
