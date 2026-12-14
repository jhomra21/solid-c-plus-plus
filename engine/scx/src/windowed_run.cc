#include <algorithm>
#include <chrono>
#include <format>
#include <fstream>
#include <iostream>
#include <memory>
#include <optional>
#include <string>

#include "app_runtime.h"
#include "bench.h"
#include "runner.h"
#include "scx/core/alloc_counter.h"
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
        document_(flags_.op_words != 0 ? flags_.op_words : tree::kDefaultOpWords),
        frames_(&document_, &font_, renderer_.get()) {
    if (flags_.bench) bench_.emplace(flags_.warmup, flags_.bench_frames);
  }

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
        resized_ = true;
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
        exposed_ = true;
        // The window may have lost its picture: the next frame is drawn whole.
        frames_.forget_damage();
        break;
    }
  }

  void on_frame(platform::Window& window) override {
    startup::mark("first_frame_callback");
    const platform::WindowMetrics metrics = window.metrics();

    const AllocationCounter counter = allocation_counter();
    const std::uint64_t allocs_before = counter != nullptr ? counter() : 0;
    const auto begun = std::chrono::steady_clock::now();

    auto drawn = frames_.draw({
        .width = metrics.logical_width,
        .height = metrics.logical_height,
        .scale = metrics.scale,
        .clear = config_.background,
        .capture = flags_.window_snap.has_value() && frames_drawn_ == 0,
        .track_damage = true,
        // A run that counts frames, and the bench, want every frame on the screen.
        .force = flags_.bench || flags_.frames != 0,
    });

    const auto ended = std::chrono::steady_clock::now();
    const std::uint64_t allocs = counter != nullptr ? counter() - allocs_before : 0;

    if (!drawn) {
      stop(window, drawn.error());

      return;
    }

    bench_frame(window, std::chrono::nanoseconds(ended - begun).count(), allocs);
    save_window_snap(window, *drawn);

    const FrameDamage& damage = frames_.last_damage();

    runtime_->trace(std::format(
        R"({{"type":"frame","t":{},"w":{},"h":{},"scale":{},"drawn":{},"damage":{},"cause":"{}"}})",
        runtime_->now_ms(), metrics.pixels.width, metrics.pixels.height, metrics.scale,
        damage.drawn, damage_json(damage.rect), take_cause()));

    // Nothing changed on screen: nothing was rendered and nothing is presented.
    if (!damage.drawn) return;
    ++frames_drawn_;

    // The window opens only now: its first visible pixels are this finished frame, never a blank.
    startup::mark("show_begin");
    window.show();
    startup::mark("show_end");
    startup::mark("first_frame_done");
    startup::report();
    log_frame(metrics);

    count_frame(window);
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

  /**
   * Why this frame was asked for: "first" for the first one, else the OS events handled since the
   * last frame ("resize", "expose", joined with "+"), else "invalidate" (a tree change, a timer or
   * a requested frame). An idle window has no frame of the last kind.
   */
  std::string take_cause() {
    std::string cause;

    if (!first_traced_) cause = "first";

    if (resized_) cause += cause.empty() ? "resize" : "+resize";

    if (exposed_) cause += cause.empty() ? "expose" : "+expose";

    if (cause.empty()) cause = "invalidate";
    first_traced_ = true;
    resized_ = false;
    exposed_ = false;

    return cause;
  }

  void save_window_snap(platform::Window& window, const std::optional<gpu::Image>& drawn) {
    if (!drawn || !flags_.window_snap) return;

    if (auto saved = image::write_png(*flags_.window_snap, drawn->size, drawn->rgba); !saved) {
      std::cerr << config_.name << ": " << one_line(saved.error()) << '\n';
      exit_code_ = kExitFailed;
    }

    window.request_close();
  }

  /** A run limited to N frames keeps asking for the next one, then closes. */
  void count_frame(platform::Window& window) const {
    if (flags_.frames == 0) return;

    if (frames_drawn_ >= flags_.frames) {
      window.request_close();
    } else {
      window.invalidate();
    }
  }

  /** Records a bench frame, asks for the next one, and writes perf.json after the last. */
  void bench_frame(platform::Window& window, std::int64_t frame_ns, std::uint64_t allocs) {
    if (!bench_) return;
    const FrameTimes& times = frames_.last_times();
    const gpu::RenderTiming& timing = renderer_->last_timing();
    const tree::PaintStats& paint = frames_.last_paint();

    bench_->add({
        .frame_ns = frame_ns,
        .layout_ns = times.layout_ns,
        .paint_ns = times.paint_ns,
        .damage_ns = times.damage_ns,
        .render_ns = times.render_ns,
        .acquire_ns = timing.acquire_ns,
        .record_ns = timing.record_ns,
        .submit_ns = timing.submit_ns,
        .present_ns = timing.present_ns,
        .visited = paint.visited,
        .culled = paint.culled,
        .emitted = paint.emitted,
        .skipped = paint.skipped,
        .skipped_nodes = paint.skipped_nodes,
        .glyphs = paint.glyphs,
        .runs_before = paint.runs_before,
        .runs_after = paint.runs_after,
        .batched = paint.batched ? 1U : 0U,
        .batch_ns = paint.batch_ns,
        .allocs = allocs,
    });

    if (!bench_->finished()) {
      window.invalidate();

      return;
    }

    write_perf(window);
    window.request_close();
  }

  void write_perf(platform::Window& window) {
    if (!bench_) return;
    const platform::WindowMetrics metrics = window.metrics();

    const std::string json = bench_->json({
        .app = config_.name,
        .adapter = renderer_->adapter().description,
        .backend = renderer_->adapter().backend,
        .nodes = static_cast<std::uint32_t>(document_.tree().node_count()),
        .pixels = metrics.pixels,
        .scale = metrics.scale,
        .allocations_counted = allocation_counter() != nullptr,
        .last_damage = frames_.last_damage().rect,
    });

    std::cout << json << '\n' << std::flush;

    if (!flags_.perf_out) return;
    std::ofstream out(*flags_.perf_out, std::ios::trunc);

    out << json << '\n';

    if (out) return;
    std::cerr << config_.name << ": cannot write " << flags_.perf_out->string() << '\n';
    exit_code_ = kExitFailed;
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
  std::optional<Bench> bench_;
  std::optional<Clock::time_point> exit_at_;
  std::uint32_t frames_drawn_ = 0;
  std::uint32_t resizes_ = 0;
  std::uint32_t exposes_ = 0;
  bool first_traced_ = false;
  bool resized_ = false;
  bool exposed_ = false;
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
