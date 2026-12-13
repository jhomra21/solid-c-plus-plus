#include "solid_app.h"

#include <array>
#include <format>
#include <fstream>
#include <iostream>

#include "scx/core/startup_trace.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"

namespace scx::hello_solid {

namespace {

constexpr const char* kUpdateFunction = "scxApp.update";

int fail(const std::string& message) {
  std::cerr << "scx-hello-solid: " << message << '\n';

  return 1;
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

  std::cout << R"({"type":"snapshot","pixels":[)" << image.size.width << ',' << image.size.height
            << "]}\n";

  return 0;
}

/** What paint culled and what the text cache did, as one JSON line. */
void print_paint(const headless::FrameRenderer& frames, const text::FontEngine& font) {
  const tree::PaintStats& paint = frames.last_paint();
  const text::TextCacheStats cache = font.cache_stats();

  std::cout
      << std::format(
             R"({{"type":"paint","visited":{},"culled":{},"emitted":{},"skipped":{},"skippedNodes":{},)"
             R"("glyphs":{},"textHits":{},)"
             R"("textMisses":{},"atlasResets":{}}})",
             paint.visited, paint.culled, paint.emitted, paint.skipped, paint.skipped_nodes,
             paint.glyphs, cache.hits, cache.misses, cache.atlas_resets)
      << '\n';
}

// Draws one frame and writes its outputs; 0 when it worked.
int capture(headless::FrameRenderer& frames, const text::FontEngine& font,
            const headless::FrameSpec& spec, const tree::Document& document,
            const std::optional<std::filesystem::path>& snap,
            const std::optional<std::filesystem::path>& tree_path) {
  const auto drawn = frames.draw(spec);

  if (!drawn) return fail(drawn.error());

  if (!drawn->has_value()) return fail("the frame was not captured");
  print_paint(frames, font);

  return write_outputs(snap, tree_path, document, **drawn);
}

}  // namespace

std::expected<text::FontEngine, std::string> load_font(const Options& options) {
  if (options.bold_font.empty()) return text::FontEngine::load(options.font, options.atlas_side);

  const std::array<text::FontFile, 2> files{
      {{.path = options.font, .weight = 400}, {.path = options.bold_font, .weight = 600}},
  };

  return text::FontEngine::load_family(files, options.atlas_side);
}

std::expected<std::unique_ptr<js_app::JsApp>, std::string> make_app(const Options& options) {
  return js_app::JsApp::create({
      .bundle = options.bundle,
      .op_words = options.op_words,
      .name = "scx-hello-solid",
  });
}

namespace {

/** The first picture and tree, then the ones after the reactive update when it was asked for. */
int capture_scenes(js_app::JsApp& app, headless::FrameRenderer& frames,
                   const text::FontEngine& font, const headless::FrameSpec& spec,
                   const Options& options) {
  if (const int code = capture(frames, font, spec, app.document(), options.snap, options.tree);
      code != 0) {
    return code;
  }

  if (options.wants_update()) {
    // The reactive update: the host calls a JS function between two frames, and nothing else.
    app.call(kUpdateFunction);

    if (const int code =
            capture(frames, font, spec, app.document(), options.after_snap, options.after_tree);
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
void run_bench(js_app::JsApp& app, headless::FrameRenderer& frames, headless::FrameSpec spec,
               std::string_view function, std::uint32_t count) {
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

  std::cerr << "scx-hello-solid: adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  auto app = make_app(options);

  if (!app) return fail(app.error());
  (*app)->set_layout_sync(
      [&] { (*app)->document().update_layout(*font, options.width, options.height); });
  std::string error;

  if (!(*app)->load(error)) return fail(error);
  headless::FrameRenderer frames(&(*app)->document(), &*font, renderer->get());

  const headless::FrameSpec spec{
      .width = options.width,
      .height = options.height,
      .scale = options.scale,
      .clear = kBackground,
      .capture = true,
      .cull = options.cull,
  };

  if (const int code = capture_scenes(**app, frames, *font, spec, options); code != 0) return code;

  if (options.bench_updates != 0) {
    run_bench(**app, frames, spec, kUpdateFunction, options.bench_updates);
  }

  if (const std::string gpu_error = (*renderer)->first_error(); !gpu_error.empty()) {
    return fail("GPU error: " + gpu_error);
  }

  return (*app)->error_count() == 0 ? 0 : 1;
}

SolidApp::SolidApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font,
                   std::unique_ptr<js_app::JsApp> app)
    : options_(std::move(options)),
      renderer_(std::move(renderer)),
      font_(std::move(font)),
      app_(std::move(app)) {}

void SolidApp::ready(platform::Window& window) {
  frames_ = std::make_unique<headless::FrameRenderer>(&app_->document(), &font_, renderer_.get());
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
}

int SolidApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;
  const std::string error = renderer_->first_error();

  if (!error.empty()) {
    std::cerr << "scx-hello-solid: GPU error: " << error << '\n';

    return 1;
  }

  return app_ && app_->error_count() != 0 ? 1 : 0;
}

void SolidApp::on_event(platform::Window& window, const platform::Event& event) {
  if (event.kind == platform::EventKind::kCloseRequested) {
    window.request_close();
  } else if (event.kind == platform::EventKind::kResized) {
    renderer_->resize(event.metrics.pixels);
  }
}

void SolidApp::on_frame(platform::Window& window) {
  const platform::WindowMetrics metrics = window.metrics();

  in_frame_ = true;
  app_->pump();

  auto drawn = frames_->draw({
      .width = metrics.logical_width,
      .height = metrics.logical_height,
      .scale = metrics.scale,
      .clear = kBackground,
  });

  in_frame_ = false;

  if (!drawn) {
    std::cerr << "scx-hello-solid: " << drawn.error() << '\n';
    exit_code_ = 1;
    window.request_close();

    return;
  }

  ++frames_drawn_;

  if (frames_drawn_ == 1) {
    // The window opens only now: its first visible pixels are this finished frame, never a blank.
    window.show();
    startup::mark("first_frame_done");
    startup::report();
  }

  if (options_.update_after_frames != 0 && frames_drawn_ == options_.update_after_frames) {
    app_->call(kUpdateFunction);
  }

  // A run limited to N frames keeps asking for the next one, since the loop draws on demand.
  if (options_.frames == 0) return;

  if (frames_drawn_ >= options_.frames) {
    window.request_close();
  } else {
    window.invalidate();
  }
}

}  // namespace scx::hello_solid
