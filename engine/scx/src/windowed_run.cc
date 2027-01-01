#include <algorithm>
#include <chrono>
#include <format>
#include <fstream>
#include <iostream>
#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "bench.h"
#include "bench_edit.h"
#include "dev_reload.h"
#include "dev_watch.h"
#include "runner.h"
#include "scx/core/alloc_counter.h"
#include "scx/core/startup_trace.h"
#include "scx/core/warm_clock.h"
#include "scx/frame_renderer.h"
#include "scx/gpu/renderer.h"
#include "scx/image/png.h"
#include "scx/platform/run_loop.h"
#include "scx/services/bridge.h"
#include "scx/tree/dump.h"
#include "scx/tree/reason.h"
#include "trace.h"

namespace scx::detail {

namespace {

std::int64_t unix_milliseconds() {
  const auto now = std::chrono::system_clock::now().time_since_epoch();

  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

std::int64_t nanoseconds_since(std::chrono::steady_clock::time_point started) {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() -
                                                              started)
      .count();
}

BenchEditMode edit_mode(const Flags& flags) {
  if (flags.bench_touch != 0) return BenchEditMode::kTouch;

  if (flags.bench_move != 0) return BenchEditMode::kMove;

  return flags.bench_cold ? BenchEditMode::kCold : BenchEditMode::kNone;
}

std::uint32_t edit_count(const Flags& flags) {
  return flags.bench_touch != 0 ? flags.bench_touch : flags.bench_move;
}

const char* edit_name(BenchEditMode mode) {
  switch (mode) {
    case BenchEditMode::kTouch:
      return "touch";
    case BenchEditMode::kMove:
      return "move";
    case BenchEditMode::kCold:
      return "cold";
    case BenchEditMode::kNone:
      break;
  }

  return "none";
}

std::uint32_t damage_mode(const tree::DamageInfo& info) {
  if (info.whole) return static_cast<std::uint32_t>(DamageMode::kWhole);

  return static_cast<std::uint32_t>(info.full ? DamageMode::kFull : DamageMode::kIncremental);
}

/** The windowed frame loop: draws on demand (D-40) and shows the window after its first frame
 * (D-42). */
class WindowedApp final : public platform::FrameHandler {
 public:
  WindowedApp(const AppConfig& config, Flags flags, std::unique_ptr<gpu::Renderer> renderer,
              text::FontEngine font, std::unique_ptr<tree::Document> document,
              const DocumentSizes& sizes, const SystemClock* clock, MadeDriver made,
              std::unique_ptr<TraceWriter> trace, std::unique_ptr<DevWatch> dev,
              services::Bridge* services)
      : config_(config),
        flags_(std::move(flags)),
        renderer_(std::move(renderer)),
        font_(std::move(font)),
        owned_document_(std::move(document)),
        document_(owned_document_.get()),
        sizes_(sizes),
        clock_(*clock),
        made_(std::move(made)),
        trace_(std::move(trace)),
        dev_(std::move(dev)),
        services_(services),
        runtime_(made_.driver.get()),
        frames_(document_, &font_, renderer_.get()) {
    if (dev_) dev_next_ = Clock::now() + DevWatch::kPoll;

    if (flags_.bench) bench_.emplace(flags_.warmup, flags_.bench_frames);
    edit_ = BenchEdit(edit_mode(flags_), edit_count(flags_));
  }

  WindowedApp(const WindowedApp&) = delete;
  WindowedApp& operator=(const WindowedApp&) = delete;
  WindowedApp(WindowedApp&&) = delete;
  WindowedApp& operator=(WindowedApp&&) = delete;
  /** A run that an exception ends has not closed the window, which goes right after this. */
  ~WindowedApp() override {
    if (services_ != nullptr) services_->shutdown();
  }

  /** Wires tree changes and service answers to the window; the app is already mounted. */
  void ready(platform::Window& window) {
    const platform::WindowMetrics metrics = window.metrics();

    runtime_->set_viewport(&font_, metrics.logical_width, metrics.logical_height);

    // Every applied batch asks the window for a frame: this is what draws a tree change, in the
    // turn that made it. Not while a frame is being made: that frame already shows it, and another
    // would be an empty one.
    const auto invalidate = [this, &window] {
      if (!in_frame_) window.invalidate();
    };

    invalidate_ = invalidate;
    document_->set_change_listener(invalidate);
    runtime_->use_turns();

    // Answers that came before there was a window are found by the first turn.
    if (services_ != nullptr) services_->set_waker([&window] { window.wake(); });

    const Clock::time_point start = Clock::now();

    if (flags_.exit_after_ms != 0) {
      exit_at_ = start + std::chrono::milliseconds(flags_.exit_after_ms);
    }

    if (flags_.update_after_ms != 0) {
      update_at_ = start + std::chrono::milliseconds(flags_.update_after_ms);
    }
  }

  int exit_code() const {
    if (exit_code_ != 0) return exit_code_;
    const std::string error = renderer_->first_error();

    if (!error.empty()) {
      std::cerr << config_.name << ": GPU error: " << one_line(error) << '\n';

      return kExitFailed;
    }

    return runtime_->error_count() == 0 ? 0 : kExitFailed;
  }

  /**
   * The exit code of a run whose window has closed. A service thread that hangs while it ends may
   * hold the lock of the Windows loader, and then the GPU and the window cannot be taken down: the
   * process ends here, before they are.
   */
  int finish() const {
    const int code = exit_code();

    return services_ != nullptr ? services_->finish(code) : code;
  }

  void on_event(platform::Window& window, const platform::Event& event) override {
    switch (event.kind) {
      case platform::EventKind::kCloseRequested:
        close(window);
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

  /** Applies the bench's edit; false when the run stopped. */
  bool prepare_frame(platform::Window& window) {
    // The bench's edit is part of the frame: apply, marks and what they save all land in `work`.
    in_frame_ = true;
    const std::string refused = edit_frame();

    in_frame_ = false;

    if (refused.empty()) return true;
    stop(window, refused);

    return false;
  }

  void on_invalidated() override { invalidated_ = true; }

  bool turn_due() const override { return runtime_->turn_due(); }

  void on_turn(platform::Window& window) override {
    if (!runtime_->turn_due()) return;
    const AllocationCounter counter = allocation_counter();
    const std::uint64_t allocs_before = allocated(counter);
    const auto begun = std::chrono::steady_clock::now();
    const Outcome ran = runtime_->turn();

    turn_ns_ += nanoseconds_since(begun);
    turn_allocs_ += allocated(counter) - allocs_before;

    if (!ran) stop(window, ran.error());
  }

  void on_frame(platform::Window& window) override {
    startup::mark("first_frame_callback");
    const platform::WindowMetrics metrics = window.metrics();

    const AllocationCounter counter = allocation_counter();
    const std::uint64_t allocs_before = allocated(counter);
    const auto begun = std::chrono::steady_clock::now();

    if (!prepare_frame(window)) return;

    auto drawn = frames_.draw({
        .width = metrics.logical_width,
        .height = metrics.logical_height,
        .scale = metrics.scale,
        .clear = config_.background,
        .capture = (flags_.window_snap.has_value() && frames_drawn_ == 0) || dev_snap_due(),
        .cull = flags_.cull,
        .track_damage = true,
        // A run that counts frames, and the bench, want every frame on the screen.
        .force = flags_.bench || flags_.frames != 0,
    });

    const auto ended = std::chrono::steady_clock::now();
    const std::uint64_t allocs = allocated(counter) - allocs_before;

    if (!drawn) {
      stop(window, drawn.error());

      return;
    }

    // The turns since the last frame are part of what this one cost: they made what it shows.
    bench_frame(window,
                std::chrono::nanoseconds(ended - begun).count() + std::exchange(turn_ns_, 0),
                allocs + std::exchange(turn_allocs_, 0));
    save_window_snap(window, *drawn);
    save_dev_snap(*drawn);

    const FrameDamage& damage = frames_.last_damage();
    const bool app_frame = take_app_frame();

    runtime_->trace(std::format(
        R"({{"type":"frame","t":{},"w":{},"h":{},"scale":{},"drawn":{},"damage":{},"cause":"{}"}})",
        runtime_->now_ms(), metrics.pixels.width, metrics.pixels.height, metrics.scale,
        damage.drawn, damage_json(damage.rect), take_cause()));

    // Nothing changed on screen: nothing was rendered and nothing is presented.
    if (!damage.drawn) return;
    count_drawn(app_frame);
    trace_reload_presented();

    // The window opens only now: its first visible pixels are this finished frame, never a blank.
    startup::mark("show_begin");
    window.show();
    startup::mark("show_end");
    startup::mark("first_frame_done");
    startup::report();
    log_frame(metrics);

    if (flags_.update_after_frames != 0 && frames_drawn_ == flags_.update_after_frames) {
      call_update(window);
    }

    count_frame(window);
  }

  void on_wake(bool timed_out) override {
    ++wakes_;

    if (timed_out) ++timed_wakes_;
  }

  std::optional<Clock::time_point> deadline() const override {
    std::optional<Clock::time_point> earliest = exit_at_;

    const auto consider = [&earliest](const std::optional<Clock::time_point>& time) {
      if (time && (!earliest || *time < *earliest)) earliest = time;
    };

    consider(update_at_);

    if (dev_) consider(dev_next_);

    if (services_ != nullptr) consider(services_->next_due());

    if (const auto timer = runtime_->next_timer()) consider(clock_.at(*timer));

    return earliest;
  }

  void on_deadline(platform::Window& window) override {
    ++deadlines_;

    if (!poll_dev(window)) return;

    if (const auto timer = runtime_->next_timer(); timer && *timer <= clock_.now()) {
      if (auto ran = runtime_->deadline_passed(); !ran) {
        stop(window, ran.error());

        return;
      }
    }

    if (update_at_ && *update_at_ <= Clock::now()) {
      update_at_.reset();
      call_update(window);
    }

    if (!exit_at_ || *exit_at_ > Clock::now()) return;
    exit_at_.reset();
    std::cout
        << std::format(
               R"({{"type":"stats","frames":{},"appFrames":{},"resized":{},"exposed":{},"wakes":{},"timedWakes":{},"deadlines":{},"jsEntries":{}{}}})",
               frames_drawn_, app_frames_, resizes_, exposes_, wakes_, timed_wakes_, deadlines_,
               config_.js ? runtime_->js_entries() : 0, service_stats())
        << '\n'
        << std::flush;
    close(window);
  }

 private:
  /**
   * The one way this app closes its window. The services end first: a setting saved just before is
   * written, and no other thread is waking the window while it goes.
   */
  void close(platform::Window& window) const {
    if (services_ != nullptr) services_->shutdown();
    window.request_close();
  }

  /** What the run did with services, for an app that has some. */
  std::string service_stats() const {
    if (services_ == nullptr) return {};
    const services::BridgeStats stats = services_->stats();

    return std::format(R"(,"services":{{"thread":{},"calls":{},"late":{}}})", stats.thread,
                       stats.calls, stats.late);
  }

  static std::uint64_t allocated(AllocationCounter counter) {
    return counter != nullptr ? counter() : 0;
  }

  /** The first frame presented after a reload ends the reload's clock: save to screen. */
  void trace_reload_presented() {
    if (!reload_unpresented_ || !dev_) return;
    reload_unpresented_ = false;
    runtime_->trace(std::format(R"({{"type":"reload_presented","t":{},"sinceWriteMs":{:.2f}}})",
                                runtime_->now_ms(), dev_->accepted_age_ms()));
  }

  /** Looks at the parent and the bundle when the poll is due. False when the window must close. */
  bool poll_dev(platform::Window& window) {
    if (!dev_ || dev_next_ > Clock::now()) return true;
    dev_next_ = Clock::now() + DevWatch::kPoll;

    return check_dev(window);
  }

  /**
   * What --dev looks at on each wake (D-61): the parent process, then the bundle. A new bundle is
   * a reload into a fresh document. False when the window was asked to close.
   */
  bool check_dev(platform::Window& window) {
    if (dev_->parent_gone()) {
      close(window);

      return false;
    }

    DevCheck checked = dev_poll(*dev_, *runtime_, sizes_);

    if (checked.poll == DevPoll::kReloaded) adopt(window, std::move(checked.fresh));

    return true;
  }

  /** The reloaded app draws on `fresh`: the old document goes, and so does what was made for it. */
  void adopt(platform::Window& window, std::unique_ptr<tree::Document> fresh) {
    std::unique_ptr<tree::Document> old = std::move(owned_document_);

    owned_document_ = std::move(fresh);
    document_ = owned_document_.get();
    // The text engine's lines and atlas were made for the old tree's nodes.
    font_.reset_text();
    frames_.set_document(document_);
    document_->set_change_listener(invalidate_);
    reloaded_ = true;
    reload_unpresented_ = true;
    ++reloads_;
    retire_document(std::move(old));
    window.invalidate();
  }

  /** The host calls the app's update function and nothing else; the change listener asks for the
   * frame. */
  void call_update(platform::Window& window) {
    if (auto called = runtime_->call_update(); !called) stop(window, called.error());
  }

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
   * Whether this frame, not the first, has an invalidation behind it. The cause cannot say: an app
   * frame that shares its turn with an OS event is named for the event. Call before take_cause().
   */
  bool take_app_frame() { return std::exchange(invalidated_, false) && first_traced_; }

  void count_drawn(bool app_frame) {
    ++frames_drawn_;

    if (app_frame) ++app_frames_;
  }

  /**
   * Why this frame was asked for: "first" for the first one, else the OS events handled since the
   * last frame ("resize", "expose", joined with "+"), else "invalidate" (a tree change, a timer or
   * a requested frame). An idle window has no frame of the last kind.
   */
  std::string take_cause() {
    std::string cause;

    if (!first_traced_) cause = "first";

    if (reloaded_) cause += cause.empty() ? "reload" : "+reload";

    if (resized_) cause += cause.empty() ? "resize" : "+resize";

    if (exposed_) cause += cause.empty() ? "expose" : "+expose";

    if (cause.empty()) cause = "invalidate";
    first_traced_ = true;
    reloaded_ = false;
    resized_ = false;
    exposed_ = false;

    return cause;
  }

  /** --dev-snaps: the first frame and the first one after each reload are read back. */
  bool dev_snap_due() const {
    return flags_.dev_snaps.has_value() && (frames_drawn_ == 0 || reload_unpresented_);
  }

  void save_dev_snap(const std::optional<gpu::Image>& drawn) {
    if (!drawn || !dev_snap_due() || !frames_.last_damage().drawn || !flags_.dev_snaps) return;
    const std::filesystem::path& folder = *flags_.dev_snaps;
    std::error_code error;

    std::filesystem::create_directories(folder, error);
    const std::string stem = frames_drawn_ == 0 ? "first" : std::format("reload-{}", reloads_);

    if (auto saved = image::write_png(folder / (stem + ".png"), drawn->size, drawn->rgba); !saved) {
      std::cerr << config_.name << ": " << one_line(saved.error()) << '\n';
    }

    std::ofstream(folder / (stem + ".tree.json"), std::ios::trunc)
        << tree::dump_json(document_->tree());
  }

  void save_window_snap(platform::Window& window, const std::optional<gpu::Image>& drawn) {
    if (!drawn || !flags_.window_snap) return;

    if (auto saved = image::write_png(*flags_.window_snap, drawn->size, drawn->rgba); !saved) {
      std::cerr << config_.name << ": " << one_line(saved.error()) << '\n';
      exit_code_ = kExitFailed;
    }

    close(window);
  }

  /** A run limited to N frames keeps asking for the next one, then closes. */
  void count_frame(platform::Window& window) const {
    if (flags_.frames == 0) return;

    if (frames_drawn_ >= flags_.frames) {
      close(window);
    } else {
      window.invalidate();
    }
  }

  /** Writes the edit of --bench-touch and --bench-move, or drops the kept frame for --bench-cold.
   */
  std::string edit_frame() {
    if (edit_.mode() == BenchEditMode::kCold) frames_.forget_damage();
    const auto started = std::chrono::steady_clock::now();
    std::string refused = edit_.apply(*document_);

    apply_ns_ = nanoseconds_since(started);

    return refused;
  }

  /** Records a bench frame, asks for the next one, and writes perf.json after the last. */
  void bench_frame(platform::Window& window, std::int64_t frame_ns, std::uint64_t allocs) {
    if (!bench_) return;
    const FrameTimes& times = frames_.last_times();
    const gpu::RenderTiming& timing = renderer_->last_timing();
    const tree::PaintStats& paint = frames_.last_paint();

    bench_->add({
        .frame_ns = frame_ns,
        .apply_ns = apply_ns_,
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
        .damage_mode = damage_mode(frames_.last_damage_info()),
        .marked = frames_.last_damage_info().marked,
        .compared = frames_.last_damage_info().compared,
        .batch_how = static_cast<std::uint32_t>(paint.batch_how),
        .allocs = allocs,
    });

    if (!bench_->finished()) {
      window.invalidate();

      return;
    }

    write_perf(window);
    close(window);
  }

  void write_perf(platform::Window& window) {
    if (!bench_) return;
    const platform::WindowMetrics metrics = window.metrics();

    const std::string json = bench_->json({
        .app = config_.name,
        .adapter = renderer_->adapter().description,
        .backend = renderer_->adapter().backend,
        .nodes = static_cast<std::uint32_t>(document_->tree().node_count()),
        .pixels = metrics.pixels,
        .scale = metrics.scale,
        .allocations_counted = allocation_counter() != nullptr,
        .check = frames_.checking(),
        .warm_clock = flags_.bench_clock_warm,
        .edit = edit_name(edit_.mode()),
        .edit_count = edit_.count(),
        .edit_targets = edit_.targets(),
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
    close(window);
  }

  void log_frame(const platform::WindowMetrics& metrics) const {
    if (!flags_.log_frames) return;

    // A JS app also says how many times the host has entered JS: a frame that shows an update has
    // more than the one before it, and an idle frame has the same.
    const std::string entries =
        config_.js ? std::format(R"(,"jsEntries":{})", runtime_->js_entries()) : std::string();

    std::cout << std::format(R"({{"type":"frame","n":{},"t":{},"w":{},"h":{},"scale":{}{}}})",
                             frames_drawn_, unix_milliseconds(), metrics.pixels.width,
                             metrics.pixels.height, metrics.scale, entries)
              << '\n'
              << std::flush;
  }

  const AppConfig& config_;
  Flags flags_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  std::unique_ptr<tree::Document> owned_document_;
  tree::Document* document_;
  DocumentSizes sizes_;
  const SystemClock& clock_;
  MadeDriver made_;
  std::unique_ptr<TraceWriter> trace_;
  std::unique_ptr<DevWatch> dev_;
  /** Null for an app without services. */
  services::Bridge* services_;
  Driver* runtime_;
  FrameRenderer frames_;
  std::optional<Bench> bench_;
  BenchEdit edit_{BenchEditMode::kNone, 0};
  std::int64_t apply_ns_ = 0;
  std::optional<Clock::time_point> exit_at_;
  std::optional<Clock::time_point> update_at_;
  bool in_frame_ = false;
  /** Time and allocations of the turns since the last frame, for the bench. */
  std::int64_t turn_ns_ = 0;
  std::uint64_t turn_allocs_ = 0;
  std::function<void()> invalidate_;
  Clock::time_point dev_next_;
  bool reloaded_ = false;
  bool reload_unpresented_ = false;
  std::uint32_t reloads_ = 0;
  std::uint32_t frames_drawn_ = 0;
  std::uint32_t app_frames_ = 0;
  std::uint32_t resizes_ = 0;
  std::uint32_t exposes_ = 0;
  std::uint64_t wakes_ = 0;
  std::uint64_t timed_wakes_ = 0;
  std::uint64_t deadlines_ = 0;
  bool first_traced_ = false;
  bool resized_ = false;
  bool exposed_ = false;
  bool invalidated_ = false;
  int exit_code_ = 0;
};

std::optional<WarmClock> bench_clock(const AppConfig& config, const Flags& flags) {
  if (!flags.bench) return std::nullopt;
  std::cerr << config.name << ": bench clock: " << (flags.bench_clock_warm ? "warm" : "quiet")
            << '\n';

  if (flags.bench_clock_warm) return std::optional<WarmClock>(std::in_place);

  return std::nullopt;
}

std::unique_ptr<DevWatch> make_dev_watch(const AppConfig& config, const Flags& flags) {
  if (!flags.dev || !config.js) return nullptr;

  return std::make_unique<DevWatch>(flags.bundle.value_or(config.bundle), flags.dev_parent);
}

int run_window(const AppConfig& config, const Flags& flags, const RunPlan& plan,
               services::Bridge* services) {
  // The GPU driver takes about 100 ms to load: start it before anything else, join it before
  // painting (D-42). Only --window-snap reads the window back, so only it asks for a surface that
  // can be copied from (D-54: Metal keeps a framebufferOnly drawable otherwise).
  gpu::RendererStart gpu_start(
      gpu::GpuOptions{.capture = flags.window_snap.has_value() || flags.dev_snaps.has_value()});

  auto font = load_fonts(config, plan);

  startup::mark("font_loaded");

  if (!font) return fail(config, one_line(font.error()), kExitFailed);

  // The app is built and mounted while the GPU worker is still setting up the device (D-42): for a
  // JS app that is V8 starting and the bundle running.
  const DocumentSizes sizes = document_sizes(config, flags);
  auto document = std::make_unique<tree::Document>(sizes.op_words, sizes.string_bytes);
  // Before the bundle is read, so a save while the app starts is seen as a change.
  std::unique_ptr<DevWatch> dev = make_dev_watch(config, flags);

  const SystemClock clock;
  std::unique_ptr<TraceWriter> trace;

  if (flags.trace) {
    auto opened = TraceWriter::open(*flags.trace);

    if (!opened) return fail(config, one_line(opened.error()), kExitUsage);
    trace = std::move(*opened);
  }

  auto made = make_driver(config, {
                                      .document = document.get(),
                                      .clock = &clock,
                                      .trace = trace.get(),
                                      .flags = &flags,
                                      .scene = plan.scene,
                                      .services = services,
                                  });

  if (!made) return fail(config, one_line(made.error()), kExitFailed);
  made->driver->set_viewport(&*font, plan.size.width, plan.size.height);

  if (auto mounted = made->driver->mount(); !mounted) {
    const std::string reason =
        config.js ? mounted.error() : "the scene was refused: " + mounted.error();

    return fail(config, one_line(reason), kExitFailed);
  }

  startup::mark("app_ready");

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

  WindowedApp app(config, flags, std::move(*renderer), std::move(*font), std::move(document), sizes,
                  &clock, std::move(*made), std::move(trace), std::move(dev), services);

  app.ready(**window);

  startup::mark("scene_built");
  startup::mark("loop_entered");

  // Only a bench run keeps another core busy, and only for the run (D-59).
  const std::optional<WarmClock> warm_clock = bench_clock(config, flags);

  platform::run(**window, app);

  return app.finish();
}

}  // namespace

int run_windowed(const AppConfig& config, const Flags& flags, const RunPlan& plan) {
  if (!config.services) return run_window(config, flags, plan, nullptr);
  services::Registry registry;

  config.services(registry);
  // Around everything else of the run, which may call it until it is gone.
  services::Bridge services(std::move(registry));
  const int code = run_window(config, flags, plan, &services);

  services.shutdown();

  return services.finish(code);
}

}  // namespace scx::detail
