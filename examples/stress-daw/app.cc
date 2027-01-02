#include "app.h"

#include <fstream>
#include <iostream>

#include "report.h"
#include "scx/core/startup_trace.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"

namespace scx::stress_daw {

namespace {

int fail(const std::string& message) {
  std::cerr << "scx-stress-daw: " << message << '\n';

  return 1;
}

void write_perf(const Options& options, const Stress& stress, const Run& run, bool windowed) {
  BatchResult batch;

  if (options.batch_bench) batch = measure_batch();

  const std::string json =
      perf_json(options, stress, run, options.batch_bench ? &batch : nullptr, windowed);

  if (options.perf_out.has_parent_path()) {
    std::filesystem::create_directories(options.perf_out.parent_path());
  }

  std::ofstream(options.perf_out, std::ios::binary) << json << '\n';
  std::cout << json << '\n';
}

int write_snapshot(const Options& options, const Stress& stress, const gpu::Image& image) {
  if (options.snap) {
    if (auto saved = image::write_png(*options.snap, image.size, image.rgba); !saved) {
      return fail(saved.error());
    }
  }

  if (options.tree) {
    if (options.tree->has_parent_path()) {
      std::filesystem::create_directories(options.tree->parent_path());
    }

    std::ofstream(*options.tree, std::ios::binary) << tree::dump_json(stress.document().tree());
  }

  return 0;
}

/** Draws the planned frames, and writes the snapshot when the frame it asked for comes up. */
int draw_planned(const Options& options, const Stress& stress, Run& run) {
  const bool wants_capture = options.snap || options.tree;

  while (!run.finished()) {
    const bool rescaled = options.rescale_after && stress.frames_drawn() >= *options.rescale_after;

    const FrameGeometry geometry{
        .width = kWindowWidth,
        .height = kWindowHeight,
        .scale = rescaled ? options.rescale_to : options.scale,
    };

    const bool capture = wants_capture && stress.frames_drawn() == options.at_frame;
    auto result = run.step(geometry, capture);

    if (!result) return fail(result.error());

    if (!capture) continue;

    if (!result->image) return fail("the frame was not captured");

    if (const int code = write_snapshot(options, stress, *result->image); code != 0) return code;
  }

  return 0;
}

int gpu_status(const Stress& stress) {
  const std::string error = stress.renderer().first_error();

  if (!error.empty()) return fail("GPU error: " + error);

  return stress.error_count() == 0 ? 0 : 1;
}

}  // namespace

int run_headless(const Options& options) {
  auto renderer = gpu::Renderer::create_offscreen();

  if (!renderer) return fail(renderer.error());
  auto parts = Stress::load_scene(options);

  if (!parts) return fail(parts.error());
  const auto stress = Stress::create(options, std::move(*renderer), std::move(*parts));
  Run run(*stress, options);

  if (const int code = draw_planned(options, *stress, run); code != 0) return code;

  if (options.measures()) write_perf(options, *stress, run, false);

  return gpu_status(*stress);
}

StressApp::StressApp(Options options, std::unique_ptr<Stress> stress)
    : options_(std::move(options)), stress_(std::move(stress)), run_(*stress_, options_) {}

int StressApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;

  return gpu_status(*stress_);
}

void StressApp::on_event(platform::Window& window, const platform::Event& event) {
  switch (event.kind) {
    case platform::EventKind::kCloseRequested:
      window.request_close();
      break;
    case platform::EventKind::kResized:
      stress_->renderer().resize(event.metrics.pixels);
      break;
    case platform::EventKind::kExposed:
    case platform::EventKind::kPointerDown:
    case platform::EventKind::kPointerUp:
    case platform::EventKind::kPointerCancel:
      break;
  }
}

void StressApp::finish(platform::Window& window) {
  if (options_.measures()) write_perf(options_, *stress_, run_, true);
  window.request_close();
}

void StressApp::on_frame(platform::Window& window) {
  startup::mark("frame_callback");
  const platform::WindowMetrics metrics = window.metrics();

  in_frame_ = true;

  auto result = run_.step(
      {
          .width = metrics.logical_width,
          .height = metrics.logical_height,
          .scale = metrics.scale,
      },
      false);

  in_frame_ = false;

  if (!result) {
    std::cerr << "scx-stress-daw: " << result.error() << '\n';
    exit_code_ = 1;
    window.request_close();

    return;
  }

  // Shown only now, so the first thing on screen is a finished frame.
  window.show();

  if (!first_frame_reported_) {
    first_frame_reported_ = true;
    startup::mark("first_frame_done");
    startup::report();
  }

  if (run_.finished()) {
    finish(window);

    return;
  }

  if (options_.animate) window.invalidate();
}

int run_windowed(const Options& options) {
  startup::mark("main");
  // The GPU driver takes about 100 ms to load, so it starts first. The font and the bundle load on
  // this thread while it does (D-42).
  gpu::RendererStart gpu_start;
  auto parts = Stress::load_scene(options);

  if (!parts) return fail(parts.error());
  startup::mark("js_app_ready");

  auto window = platform::create_window({
      .title = "scx stress-daw",
      .width = kWindowWidth,
      .height = kWindowHeight,
      .visible = false,
  });

  if (!window) return fail(window.error());
  startup::mark("window_created");
  // The first layout shapes every text line of the scene, about 47 ms (D-49). It needs the tree,
  // the font and the window's size, not the renderer, so it runs while the GPU worker starts. The
  // first frame lays out again only when the size differs, since Layout::compute checks it.
  const platform::WindowMetrics metrics = (*window)->metrics();
  parts->font.expect_scale(metrics.scale);
  parts->app->document().update_layout(parts->font, metrics.logical_width, metrics.logical_height);
  startup::mark("pre_layout_done");
  auto renderer = gpu_start.finish((*window)->native_handle(), (*window)->metrics().pixels);

  if (!renderer) return fail(renderer.error());
  startup::mark("renderer_created");
  auto stress = Stress::create(options, std::move(*renderer), std::move(*parts));
  startup::mark("scene_built");
  std::cerr << "scx-stress-daw: adapter " << stress->renderer().adapter().description << " ("
            << stress->renderer().adapter().kind << ", " << stress->renderer().adapter().backend
            << ")\n";
  StressApp app(options, std::move(stress));
  startup::mark("app_created");

  platform::run(**window, app);

  return app.exit_code();
}

}  // namespace scx::stress_daw
