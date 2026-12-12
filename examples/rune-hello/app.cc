#include "app.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <format>
#include <fstream>
#include <iostream>

#include "scene.h"
#include "scx/core/startup_trace.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"

namespace scx::rune_hello {

namespace {

constexpr std::uint32_t kAtlasSide = 512;
constexpr std::size_t kOpWords = 2048;
constexpr std::size_t kStringBytes = 8192;

int fail(const std::string& message) {
  std::cerr << "scx-rune-hello: " << message << '\n';

  return 1;
}

std::int64_t unix_milliseconds() {
  const auto now = std::chrono::system_clock::now().time_since_epoch();

  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

int write_outputs(const Options& options, const tree::Document& document, const gpu::Image& image) {
  if (options.snap) {
    if (auto saved = image::write_png(*options.snap, image.size, image.rgba); !saved) {
      return fail(saved.error());
    }
  }

  if (options.tree) {
    std::filesystem::create_directories(options.tree->parent_path());
    std::ofstream(*options.tree, std::ios::binary) << tree::dump_json(document.tree());
  }

  std::cout << std::format(R"({{"type":"snapshot","pixels":[{},{}]}})", image.size.width,
                           image.size.height)
            << '\n';

  return 0;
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

int run_headless(const Options& options) {
  auto font = load_font(options);

  if (!font) return fail(font.error());
  auto renderer = gpu::Renderer::create_offscreen();

  if (!renderer) return fail(renderer.error());
  const gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << "scx-rune-hello: adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  tree::Document document(kOpWords, kStringBytes);
  std::string error;

  if (!build_scene(document, options.on, error)) return fail(error);
  headless::FrameRenderer frames(&document, &*font, renderer->get());
  const LogicalSize size = options.logical_size();

  auto drawn = frames.draw({
      .width = size.width,
      .height = size.height,
      .scale = options.scale,
      .clear = kBackground,
      .capture = true,
  });

  if (!drawn) return fail(drawn.error());

  if (const std::string gpu_error = (*renderer)->first_error(); !gpu_error.empty()) {
    return fail("GPU error: " + gpu_error);
  }

  if (!drawn->has_value()) return fail("the frame was not captured");

  return write_outputs(options, document, **drawn);
}

RuneHelloApp::RuneHelloApp(Options options, std::unique_ptr<gpu::Renderer> renderer,
                           text::FontEngine font)
    : options_(std::move(options)),
      renderer_(std::move(renderer)),
      font_(std::move(font)),
      document_(kOpWords, kStringBytes),
      frames_(&document_, &font_, renderer_.get()),
      on_(options_.on) {}

bool RuneHelloApp::ready(platform::Window& window, std::string& error) {
  // Every applied batch asks the window for a frame: this is what draws a tree change.
  document_.set_change_listener([&window] { window.invalidate(); });

  const Clock::time_point start = Clock::now();

  if (options_.toggle_after_ms != 0) {
    toggle_at_ = start + std::chrono::milliseconds(options_.toggle_after_ms);
  }

  if (options_.exit_after_ms != 0) {
    exit_at_ = start + std::chrono::milliseconds(options_.exit_after_ms);
  }

  return build_scene(document_, on_, error);
}

int RuneHelloApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;
  const std::string error = renderer_->first_error();

  if (error.empty()) return 0;
  std::cerr << "scx-rune-hello: GPU error: " << error << '\n';

  return 1;
}

void RuneHelloApp::on_event(platform::Window& window, const platform::Event& event) {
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
  }
}

void RuneHelloApp::log_frame(const platform::WindowMetrics& metrics) const {
  if (!options_.log_frames) return;

  std::cout << std::format(R"({{"type":"frame","n":{},"t":{},"w":{},"h":{},"scale":{},"on":{}}})",
                           frames_drawn_, unix_milliseconds(), metrics.pixels.width,
                           metrics.pixels.height, metrics.scale, on_)
            << '\n'
            << std::flush;
}

void RuneHelloApp::on_frame(platform::Window& window) {
  const platform::WindowMetrics metrics = window.metrics();

  auto drawn = frames_.draw({
      .width = metrics.logical_width,
      .height = metrics.logical_height,
      .scale = metrics.scale,
      .clear = kBackground,
      .capture = options_.window_snap.has_value() && frames_drawn_ == 0,
  });

  if (!drawn) {
    std::cerr << "scx-rune-hello: " << drawn.error() << '\n';
    exit_code_ = 1;
    window.request_close();

    return;
  }

  if (drawn->has_value() && options_.window_snap) {
    if (auto saved = image::write_png(*options_.window_snap, (*drawn)->size, (*drawn)->rgba);
        !saved) {
      std::cerr << "scx-rune-hello: " << saved.error() << '\n';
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

std::optional<platform::FrameHandler::Clock::time_point> RuneHelloApp::deadline() const {
  if (toggle_at_ && exit_at_) return std::min(*toggle_at_, *exit_at_);

  return toggle_at_ ? toggle_at_ : exit_at_;
}

void RuneHelloApp::print_stats() const {
  std::cout << std::format(R"({{"type":"stats","frames":{},"resized":{},"exposed":{}}})",
                           frames_drawn_, resizes_, exposes_)
            << '\n'
            << std::flush;
}

void RuneHelloApp::on_deadline(platform::Window& window) {
  const Clock::time_point now = Clock::now();

  if (toggle_at_ && *toggle_at_ <= now) {
    toggle_at_.reset();
    on_ = !on_;

    if (!apply_scene(document_, on_)) {
      exit_code_ = 1;
      window.request_close();
    }
  }

  if (exit_at_ && *exit_at_ <= now) {
    exit_at_.reset();
    print_stats();
    window.request_close();
  }
}

}  // namespace scx::rune_hello
