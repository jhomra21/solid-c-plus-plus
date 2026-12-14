#include <algorithm>
#include <chrono>
#include <format>
#include <iostream>
#include <memory>
#include <optional>

#include "app_runtime.h"
#include "runner.h"
#include "scx/core/startup_trace.h"
#include "scx/frame_renderer.h"
#include "scx/gpu/renderer.h"
#include "scx/image/png.h"
#include "scx/platform/run_loop.h"
#include "scx/tree/reason.h"

namespace scx::detail {

namespace {

std::int64_t unix_milliseconds() {
  const auto now = std::chrono::system_clock::now().time_since_epoch();

  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

/** The windowed frame loop: draws on demand (D-40) and shows the window after its first frame
 * (D-42). */
class WindowedApp final : public platform::FrameHandler {
 public:
  WindowedApp(const AppConfig& config, Flags flags, std::unique_ptr<gpu::Renderer> renderer,
              text::FontEngine font)
      : config_(config),
        flags_(std::move(flags)),
        renderer_(std::move(renderer)),
        font_(std::move(font)),
        frames_(&document_, &font_, renderer_.get()) {}

  /** Mounts the app and wires tree changes to the window. False, with the reason, on failure. */
  bool ready(platform::Window& window, std::unique_ptr<AppInstance> app,
             std::unique_ptr<TraceWriter> trace, std::string& error) {
    app_ = std::move(app);
    trace_ = std::move(trace);
    runtime_ = std::make_unique<Runtime>(&document_, app_.get(), &clock_, nullptr, trace_.get());
    const platform::WindowMetrics metrics = window.metrics();

    runtime_->set_viewport(&font_, metrics.logical_width, metrics.logical_height);
    // Every applied batch asks the window for a frame: this is what draws a tree change.
    document_.set_change_listener([&window] { window.invalidate(); });

    if (flags_.exit_after_ms != 0) {
      exit_at_ = Clock::now() + std::chrono::milliseconds(flags_.exit_after_ms);
    }

    auto mounted = runtime_->mount();

    if (mounted) return true;
    error = "the scene was refused: " + mounted.error();

    return false;
  }

  int exit_code() const {
    if (exit_code_ != 0) return exit_code_;
    const std::string error = renderer_->first_error();

    if (error.empty()) return 0;
    std::cerr << config_.name << ": GPU error: " << one_line(error) << '\n';

    return kExitFailed;
  }

  void on_event(platform::Window& window, const platform::Event& event) override {
    switch (event.kind) {
      case platform::EventKind::kCloseRequested:
        window.request_close();
        break;
      case platform::EventKind::kResized:
        ++resizes_;
        renderer_->resize(event.metrics.pixels);
        runtime_->set_viewport(&font_, event.metrics.logical_width, event.metrics.logical_height);
        break;
      case platform::EventKind::kPointerDown:
        pointer(window, tree::PointerInput::Kind::kDown, event);
        break;
      case platform::EventKind::kPointerUp:
        pointer(window, tree::PointerInput::Kind::kUp, event);
        break;
      case platform::EventKind::kPointerCancel:
        pointer(window, tree::PointerInput::Kind::kCancel, event);
        break;
      case platform::EventKind::kExposed:
        ++exposes_;
        break;
    }
  }

  void on_frame(platform::Window& window) override {
    startup::mark("first_frame_callback");
    const platform::WindowMetrics metrics = window.metrics();

    auto drawn = frames_.draw({
        .width = metrics.logical_width,
        .height = metrics.logical_height,
        .scale = metrics.scale,
        .clear = config_.background,
        .capture = flags_.window_snap.has_value() && frames_drawn_ == 0,
    });

    if (!drawn) {
      stop(window, drawn.error());

      return;
    }

    if (drawn->has_value() && flags_.window_snap) {
      if (auto saved = image::write_png(*flags_.window_snap, (*drawn)->size, (*drawn)->rgba);
          !saved) {
        std::cerr << config_.name << ": " << one_line(saved.error()) << '\n';
        exit_code_ = kExitFailed;
      }

      window.request_close();
    }

    ++frames_drawn_;
    runtime_->trace(std::format(R"({{"type":"frame","t":{},"w":{},"h":{},"scale":{}}})",
                                runtime_->now_ms(), metrics.pixels.width, metrics.pixels.height,
                                metrics.scale));

    // The window opens only now: its first visible pixels are this finished frame, never a blank.
    startup::mark("show_begin");
    window.show();
    startup::mark("show_end");
    startup::mark("first_frame_done");
    startup::report();
    log_frame(metrics);

    if (flags_.frames == 0) return;

    // A run limited to N frames keeps asking for the next one, then closes.
    if (frames_drawn_ >= flags_.frames) {
      window.request_close();
    } else {
      window.invalidate();
    }
  }

  std::optional<Clock::time_point> deadline() const override {
    const auto timer = runtime_->next_timer();

    if (!timer) return exit_at_;
    const Clock::time_point due = clock_.at(*timer);

    return exit_at_ ? std::min(*exit_at_, due) : due;
  }

  void on_deadline(platform::Window& window) override {
    if (auto ran = runtime_->advance_to(clock_.now()); !ran) {
      stop(window, ran.error());

      return;
    }

    if (!exit_at_ || *exit_at_ > Clock::now()) return;
    exit_at_.reset();
    std::cout << std::format(R"({{"type":"stats","frames":{},"resized":{},"exposed":{}}})",
                             frames_drawn_, resizes_, exposes_)
              << '\n'
              << std::flush;
    window.request_close();
  }

 private:
  void pointer(platform::Window& window, tree::PointerInput::Kind kind,
               const platform::Event& event) {
    const tree::PointerInput input{
        .kind = kind,
        .x = event.x,
        .y = event.y,
        .time_ms = runtime_->now_ms(),
    };

    if (auto handled = runtime_->input(std::span(&input, 1)); !handled) {
      stop(window, handled.error());
    }
  }

  void stop(platform::Window& window, const std::string& message) {
    std::cerr << config_.name << ": " << one_line(message) << '\n';
    exit_code_ = kExitFailed;
    window.request_close();
  }

  void log_frame(const platform::WindowMetrics& metrics) const {
    if (!flags_.log_frames) return;

    std::cout << std::format(R"({{"type":"frame","n":{},"t":{},"w":{},"h":{},"scale":{}}})",
                             frames_drawn_, unix_milliseconds(), metrics.pixels.width,
                             metrics.pixels.height, metrics.scale)
              << '\n'
              << std::flush;
  }

  const AppConfig& config_;
  Flags flags_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  tree::Document document_;
  SystemClock clock_;
  std::unique_ptr<AppInstance> app_;
  std::unique_ptr<TraceWriter> trace_;
  std::unique_ptr<Runtime> runtime_;
  FrameRenderer frames_;
  std::optional<Clock::time_point> exit_at_;
  std::uint32_t frames_drawn_ = 0;
  std::uint32_t resizes_ = 0;
  std::uint32_t exposes_ = 0;
  int exit_code_ = 0;
};

}  // namespace

int run_windowed(const AppConfig& config, const Flags& flags, const RunPlan& plan) {
  // The GPU driver takes about 100 ms to load: start it before anything else, join it before
  // painting (D-42). Only --window-snap reads the window back, so only it asks for a surface that
  // can be copied from (D-54: Metal keeps a framebufferOnly drawable otherwise).
  gpu::RendererStart gpu_start(gpu::GpuOptions{.capture = flags.window_snap.has_value()});
  auto font = load_fonts(config, plan);

  startup::mark("font_loaded");

  if (!font) return fail(config, one_line(font.error()), kExitFailed);

  auto window = platform::create_window({
      .title = flags.title.value_or(config.title),
      .width = plan.size.width,
      .height = plan.size.height,
      .visible = flags.show_early,
  });

  if (!window) return fail(config, one_line(window.error()), kExitFailed);
  startup::mark("window_created");

  auto renderer = gpu_start.finish((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) return fail(config, one_line(renderer.error()), kExitFailed);
  startup::mark("renderer_created");
  const gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << config.name << ": adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  WindowedApp app(config, flags, std::move(*renderer), std::move(*font));
  std::string error;

  std::unique_ptr<TraceWriter> trace;

  if (flags.trace) {
    auto opened = TraceWriter::open(*flags.trace);

    if (!opened) return fail(config, one_line(opened.error()), kExitUsage);
    trace = std::move(*opened);
  }

  if (!app.ready(**window, config.make_app(plan.scene), std::move(trace), error)) {
    return fail(config, one_line(error), kExitFailed);
  }

  startup::mark("scene_built");
  startup::mark("loop_entered");
  platform::run(**window, app);

  return app.exit_code();
}

}  // namespace scx::detail
