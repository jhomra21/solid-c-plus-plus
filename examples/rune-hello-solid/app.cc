#include "app.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <format>
#include <fstream>
#include <iostream>

#include "scx/core/startup_trace.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"

namespace scx::rune_hello_solid {

namespace {

constexpr std::uint32_t kAtlasSide = 512;

// The same op buffer sizes as the C++ twin, so the benchmark compares like with like.
constexpr std::size_t kOpWords = 2048;
constexpr std::size_t kStringBytes = 8192;
constexpr const char* kToggleFunction = "scxApp.toggle";

int fail(const std::string& message) {
  std::cerr << "scx-rune-hello-solid: " << message << '\n';

  return 1;
}

std::int64_t unix_milliseconds() {
  const auto now = std::chrono::system_clock::now().time_since_epoch();

  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

int write_outputs(const std::optional<std::filesystem::path>& snap,
                  const std::optional<std::filesystem::path>& tree_path,
                  const tree::Document& document, const gpu::Image& image) {
  if (snap) {
    if (auto saved = image::write_png(*snap, image.size, image.rgba); !saved) {
      return fail(saved.error());
    }
  }

  if (tree_path) {
    std::filesystem::create_directories(tree_path->parent_path());
    std::ofstream(*tree_path, std::ios::binary) << tree::dump_json(document.tree());
  }

  std::cout << std::format(R"({{"type":"snapshot","pixels":[{},{}]}})", image.size.width,
                           image.size.height)
            << '\n';

  return 0;
}

// Draws one frame and writes its outputs; 0 when it worked.
int capture(FrameRenderer& frames, const FrameSpec& spec, const tree::Document& document,
            const std::optional<std::filesystem::path>& snap,
            const std::optional<std::filesystem::path>& tree_path) {
  const auto drawn = frames.draw(spec);

  if (!drawn) return fail(drawn.error());

  if (!drawn->has_value()) return fail("the frame was not captured");

  return write_outputs(snap, tree_path, document, **drawn);
}

}  // namespace

std::expected<text::FontEngine, std::string> load_font(const Options& options) {
  const std::array<text::FontFile, 1> files{
      {
          {.path = options.font_dir / "Inter-SemiBold.ttf", .weight = 600},
      },
  };

  return text::FontEngine::load_family(files, kAtlasSide);
}

std::expected<std::unique_ptr<js_app::JsApp>, std::string> make_app(const Options& options) {
  return js_app::JsApp::create({
      .bundle = options.bundle,
      .op_words = kOpWords,
      .string_bytes = kStringBytes,
      .launch = {{"on", js::Value::number(options.on ? 1 : 0)}},
      .name = "scx-rune-hello-solid",
  });
}

namespace {

/** The first picture and tree, then the ones after the reactive update when it was asked for. */
int capture_scenes(js_app::JsApp& app, FrameRenderer& frames, const FrameSpec& spec,
                   const Options& options) {
  if (const int code = capture(frames, spec, app.document(), options.snap, options.tree);
      code != 0) {
    return code;
  }

  if (options.wants_toggle()) {
    // The reactive update: the host calls a JS function between two frames, and nothing else.
    app.call(kToggleFunction);

    if (const int code =
            capture(frames, spec, app.document(), options.after_snap, options.after_tree);
        code != 0) {
      return code;
    }
  }

  return 0;
}

/**
 * The same frame as a window's, without a capture: JS handler, flush, drain, apply, layout, draw.
 * One line of timings goes to stdout.
 */
void run_bench(js_app::JsApp& app, FrameRenderer& frames, FrameSpec spec, std::string_view function,
               std::uint32_t count) {
  spec.capture = false;

  const auto frames_run = app.bench_updates(function, count, [&] {
    if (const auto drawn = frames.draw(spec); !drawn) std::cerr << drawn.error() << '\n';
  });

  std::cout << js_app::bench_json(frames_run) << '\n';
}

}  // namespace

int run_headless(const Options& options) {
  auto font = load_font(options);

  if (!font) return fail(font.error());
  auto renderer = gpu::Renderer::create_offscreen();

  if (!renderer) return fail(renderer.error());
  const gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << "scx-rune-hello-solid: adapter " << adapter.description << " (" << adapter.kind
            << ", " << adapter.backend << ")\n";
  auto app = make_app(options);

  if (!app) return fail(app.error());
  const LogicalSize size = options.logical_size();

  (*app)->set_layout_sync(
      [&] { (*app)->document().update_layout(*font, size.width, size.height); });
  std::string error;

  if (!(*app)->load(error)) return fail(error);
  FrameRenderer frames(&(*app)->document(), &*font, renderer->get());

  const FrameSpec spec{
      .width = size.width,
      .height = size.height,
      .scale = options.scale,
      .clear = kBackground,
      .capture = true,
  };

  if (const int code = capture_scenes(**app, frames, spec, options); code != 0) return code;

  if (options.bench_updates != 0) {
    run_bench(**app, frames, spec, kToggleFunction, options.bench_updates);
  }

  if (const std::string gpu_error = (*renderer)->first_error(); !gpu_error.empty()) {
    return fail("GPU error: " + gpu_error);
  }

  return (*app)->error_count() == 0 ? 0 : 1;
}

RuneHelloSolidApp::RuneHelloSolidApp(Options options, std::unique_ptr<gpu::Renderer> renderer,
                                     text::FontEngine font, std::unique_ptr<js_app::JsApp> app)
    : options_(std::move(options)),
      renderer_(std::move(renderer)),
      font_(std::move(font)),
      app_(std::move(app)),
      frames_(&app_->document(), &font_, renderer_.get()),
      on_(options_.on) {}

bool RuneHelloSolidApp::ready(platform::Window& window, std::string& /*error*/) {
  // Every applied batch asks the window for a frame, except while a frame is already being made.
  app_->document().set_change_listener([this, &window] {
    if (!in_frame_) window.invalidate();
  });
  app_->set_frame_requester([this, &window] {
    if (!in_frame_) window.invalidate();
  });
  app_->set_layout_sync([this, &window] {
    const platform::WindowMetrics metrics = window.metrics();

    app_->document().update_layout(font_, metrics.logical_width, metrics.logical_height);
  });

  const Clock::time_point start = Clock::now();

  if (options_.toggle_after_ms != 0) {
    toggle_at_ = start + std::chrono::milliseconds(options_.toggle_after_ms);
  }

  if (options_.exit_after_ms != 0) {
    exit_at_ = start + std::chrono::milliseconds(options_.exit_after_ms);
  }

  return true;
}

int RuneHelloSolidApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;
  const std::string error = renderer_->first_error();

  if (!error.empty()) {
    std::cerr << "scx-rune-hello-solid: GPU error: " << error << '\n';

    return 1;
  }

  return app_->error_count() == 0 ? 0 : 1;
}

void RuneHelloSolidApp::on_event(platform::Window& window, const platform::Event& event) {
  switch (event.kind) {
    case platform::EventKind::kCloseRequested:
      window.request_close();
      break;
    case platform::EventKind::kResized:
      ++resizes_;
      renderer_->resize(event.metrics.pixels);
      break;
    case platform::EventKind::kExposed:
      ++exposes_;
      break;
    case platform::EventKind::kPointerDown:
    case platform::EventKind::kPointerUp:
    case platform::EventKind::kPointerCancel:
      break;
  }
}

void RuneHelloSolidApp::log_frame(const platform::WindowMetrics& metrics) const {
  if (!options_.log_frames) return;

  std::cout << std::format(R"({{"type":"frame","n":{},"t":{},"w":{},"h":{},"scale":{},"on":{}}})",
                           frames_drawn_, unix_milliseconds(), metrics.pixels.width,
                           metrics.pixels.height, metrics.scale, on_)
            << '\n'
            << std::flush;
}

void RuneHelloSolidApp::on_frame(platform::Window& window) {
  const platform::WindowMetrics metrics = window.metrics();

  in_frame_ = true;
  app_->pump();

  auto drawn = frames_.draw({
      .width = metrics.logical_width,
      .height = metrics.logical_height,
      .scale = metrics.scale,
      .clear = kBackground,
      .capture = options_.window_snap.has_value() && frames_drawn_ == 0,
  });

  in_frame_ = false;

  if (!drawn) {
    std::cerr << "scx-rune-hello-solid: " << drawn.error() << '\n';
    exit_code_ = 1;
    window.request_close();

    return;
  }

  if (drawn->has_value() && options_.window_snap) {
    if (auto saved = image::write_png(*options_.window_snap, (*drawn)->size, (*drawn)->rgba);
        !saved) {
      std::cerr << "scx-rune-hello-solid: " << saved.error() << '\n';
      exit_code_ = 1;
    }

    window.request_close();
  }

  ++frames_drawn_;

  // The window opens only now: its first visible pixels are this finished frame, never a blank.
  window.show();
  startup::mark("first_frame_done");
  startup::report();
  log_frame(metrics);

  if (options_.frames == 0) return;

  // A run limited to N frames keeps asking for the next one, then closes.
  if (frames_drawn_ >= options_.frames) {
    window.request_close();
  } else {
    window.invalidate();
  }
}

std::optional<platform::FrameHandler::Clock::time_point> RuneHelloSolidApp::deadline() const {
  if (toggle_at_ && exit_at_) return std::min(*toggle_at_, *exit_at_);

  return toggle_at_ ? toggle_at_ : exit_at_;
}

void RuneHelloSolidApp::print_stats() const {
  std::cout << std::format(R"({{"type":"stats","frames":{},"resized":{},"exposed":{}}})",
                           frames_drawn_, resizes_, exposes_)
            << '\n'
            << std::flush;
}

void RuneHelloSolidApp::on_deadline(platform::Window& window) {
  const Clock::time_point now = Clock::now();

  if (toggle_at_ && *toggle_at_ <= now) {
    toggle_at_.reset();
    on_ = !on_;
    // The host calls a JS function and nothing else; the change listener asks for the frame.
    app_->call(kToggleFunction);
  }

  if (exit_at_ && *exit_at_ <= now) {
    exit_at_.reset();
    print_stats();
    window.request_close();
  }
}

}  // namespace scx::rune_hello_solid
