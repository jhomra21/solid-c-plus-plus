#include "scx/js_app.h"

#include <chrono>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>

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
  auto layer = js::open_runtime_layer(SCX_SOLID_RUNTIME_PATH);

  if (!layer) return std::unexpected(options.name + ": " + layer.error().message);
  auto runtime = js::backend::create_runtime({.watchdog_ms = options.watchdog_ms});

  if (!runtime) {
    return std::unexpected(std::string(js::backend::name()) + ": " + runtime.error().message);
  }

  // Before the host installs anything, so the script starts in a bare context.
  if (auto loaded = js::load_runtime_layer(**runtime, *layer); !loaded) {
    return std::unexpected(options.name + ": " + loaded.error().message);
  }

  std::unique_ptr<JsApp> app(new JsApp(std::move(options), std::move(*runtime)));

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

  js_host::BridgeHooks hooks{
      .sync =
          [raw = app.get()] {
            raw->session_->apply_batch();

            if (raw->layout_sync_) raw->layout_sync_();
          },
      .request_frame =
          [raw = app.get()] {
            if (raw->frame_requester_) raw->frame_requester_();
          },
  };

  const std::string prefix = app->options_.name;

  auto session = js_host::Session::create(
      *app->runtime_, *app->document_, std::move(hooks),
      [](std::string_view level, std::string_view text) {
        std::cerr << js_host::console_json(level, text) << '\n';
      },
      *clock);

  if (!session) return std::unexpected(prefix + ": " + session.error().message);
  app->session_ = std::move(*session);

  if (!app->options_.launch.empty()) {
    if (auto set = app->session_->set_global_object("scxLaunch", app->options_.launch); !set) {
      return std::unexpected(prefix + ": " + set.error().message);
    }
  }

  return app;
}

JsApp::JsApp(JsAppOptions options, std::unique_ptr<js::Runtime> runtime)
    : options_(std::move(options)), runtime_(std::move(runtime)) {}

JsApp::~JsApp() = default;

bool JsApp::load(std::string& error) {
  auto source = read_file(options_.bundle);

  if (!source) {
    error = source.error();

    return false;
  }

  startup::mark("js_bundle_read");
  session_->load(*source, options_.bundle.filename().string());
  print_reports();

  return true;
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
  if (const auto due = session_->next_timer(); due && *due <= now) session_->run_timers(now);

  session_->pump_if_wanted();
  print_reports();
}

std::expected<void, std::string> JsApp::advance_virtual(VirtualClock& clock, Millis target) {
  const auto advanced = session_->advance_virtual(clock, target);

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
