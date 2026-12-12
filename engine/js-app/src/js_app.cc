#include "scx/js_app/js_app.h"

#include <chrono>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>

#include "scx/core/startup_trace.h"
#include "scx/js/backend.h"

namespace scx::js_app {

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

std::expected<std::unique_ptr<JsApp>, std::string> JsApp::create(AppOptions options) {
  auto layer = js::open_runtime_layer({
      .script = SCX_SOLID_RUNTIME_PATH,
      .snapshot = SCX_SOLID_SNAPSHOT_PATH,
      .code_cache = SCX_SOLID_CODE_CACHE_PATH,
  });

  if (!layer) return std::unexpected(options.name + ": " + layer.error().message);
  auto runtime = js::backend::create_runtime(js::with_layer({}, *layer));

  if (!runtime) {
    return std::unexpected(std::string(js::backend::name()) + ": " + runtime.error().message);
  }

  // Before the host installs anything, so a restored snapshot and an evaluated script start from
  // the same bare context.
  if (auto loaded = js::load_runtime_layer(**runtime, *layer); !loaded) {
    return std::unexpected(options.name + ": " + loaded.error().message);
  }

  std::unique_ptr<JsApp> app(new JsApp(std::move(options), std::move(*runtime)));

  js_host::BridgeHooks hooks{
      .sync =
          [raw = app.get()] {
            raw->session_->bridge().apply();

            if (raw->layout_sync_) raw->layout_sync_();
          },
      .request_frame =
          [raw = app.get()] {
            if (raw->frame_requester_) raw->frame_requester_();
          },
  };

  const std::string prefix = app->options_.name;

  auto session = js_host::Session::create(*app->runtime_, app->document_, std::move(hooks),
                                          [](std::string_view level, std::string_view text) {
                                            std::cerr << js_host::console_json(level, text) << '\n';
                                          });

  if (!session) return std::unexpected(prefix + ": " + session.error().message);
  app->session_ = std::move(*session);

  if (!app->options_.launch.empty()) {
    if (auto set = app->session_->set_global_object("scxLaunch", app->options_.launch); !set) {
      return std::unexpected(prefix + ": " + set.error().message);
    }
  }

  return app;
}

JsApp::JsApp(AppOptions options, std::unique_ptr<js::Runtime> runtime)
    : options_(std::move(options)),
      runtime_(std::move(runtime)),
      document_(options_.op_words, options_.string_bytes) {}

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

void JsApp::pump() {
  session_->pump();
  print_reports();
}

std::vector<BenchFrame> JsApp::bench_updates(std::string_view path, std::size_t count,
                                             const std::function<void()>& draw_frame) {
  std::vector<BenchFrame> frames;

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

std::string bench_json(std::span<const BenchFrame> frames) {
  std::string line =
      std::format(R"({{"type":"bench","backend":"{}","version":"{}","updates":{},"jsNs":[)",
                  js::backend::name(), js::backend::version(), frames.size());

  const char* separator = "";

  for (const BenchFrame& frame : frames) {
    line += std::format("{}{}", separator, frame.js_ns);
    separator = ",";
  }

  line += R"(],"frameNs":[)";
  separator = "";

  for (const BenchFrame& frame : frames) {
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

}  // namespace scx::js_app
