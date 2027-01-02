#include <format>
#include <fstream>
#include <iostream>
#include <optional>

#include "dev_reload.h"
#include "dev_watch.h"
#include "drive.h"
#include "runner.h"
#include "scene_file.h"
#include "script.h"
#include "scx/frame_renderer.h"
#include "scx/gpu/renderer.h"
#include "scx/image/png.h"
#include "scx/image/sha256.h"
#include "scx/services/fixture.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/reason.h"
#include "trace.h"

namespace scx::detail {

namespace {

std::expected<void, std::string> write_tree(const std::filesystem::path& path,
                                            const tree::Document& document) {
  std::ofstream out(path, std::ios::binary);

  out << tree::dump_json(document.tree());
  out.flush();

  if (!out) return std::unexpected("cannot write " + path.string());

  return {};
}

/** What paint culled and what the text cache did, as one JSON line (the JS apps' text-cache runs).
 */
void print_paint(const FrameRenderer& frames, const text::FontEngine& font,
                 const tree::LayoutStats& layout) {
  const tree::PaintStats& paint = frames.last_paint();
  const text::TextCacheStats cache = font.cache_stats();

  std::cout
      << std::format(
             R"({{"type":"paint","visited":{},"culled":{},"emitted":{},"skipped":{},"skippedNodes":{},)"
             R"("glyphs":{},"textHits":{},)"
             R"("textMisses":{},"atlasResets":{},"layoutPasses":{},"measures":{}}})",
             paint.visited, paint.culled, paint.emitted, paint.skipped, paint.skipped_nodes,
             paint.glyphs, cache.hits, cache.misses, cache.atlas_resets, layout.passes,
             layout.measures)
      << '\n';
}

/** Draws the current tree offscreen, on the first use creating the renderer (one adapter line). */
class OffscreenFrames final : public FrameSink {
 public:
  OffscreenFrames(const AppConfig* config, const RunPlan* plan, const Flags* flags,
                  tree::Document* document, text::FontEngine* font, Driver* runtime)
      : config_(config),
        plan_(plan),
        flags_(flags),
        font_(font),
        document_(document),
        runtime_(runtime) {}

  /** The run reloaded: the frame renderer, once there is one, draws this document from now on. */
  void set_document(tree::Document* document) {
    document_ = document;

    if (frames_) frames_->set_document(document);
  }

  std::string paint_state() const override {
    if (!frames_) return "none";
    const tree::Document* painted = frames_->painted_document();

    if (painted == nullptr) return "detached";

    return painted == document_ ? "current" : "stale";
  }

  /** A request the machine cannot honor (no GPU adapter) rather than a failure of the run. */
  bool no_adapter() const { return no_adapter_; }

  /** True when a GPU error was recorded: the text, one line. */
  std::string gpu_error() const { return renderer_ ? renderer_->first_error() : std::string(); }

  Outcome snap(const std::filesystem::path& path) override {
    if (auto ready = ensure_renderer(); !ready) return ready;

    // One renderer for the whole run: a snapshot after a change reports what the change damaged.
    if (!frames_) frames_.emplace(document_, font_, renderer_.get());

    auto drawn = frames_->draw(spec(true));

    if (!drawn) return std::unexpected(one_line(drawn.error()));

    if (const std::string gpu_error = renderer_->first_error(); !gpu_error.empty()) {
      return std::unexpected(one_line("GPU error: " + gpu_error));
    }

    if (!drawn->has_value()) return std::unexpected("the frame was not captured");
    const gpu::Image& image = **drawn;

    if (auto saved = image::write_png(path, image.size, image.rgba); !saved) {
      return std::unexpected(one_line(saved.error()));
    }

    const tree::PixelRect& damage = frames_->last_damage().rect;

    runtime_->trace(std::format(
        R"({{"type":"frame","t":{},"w":{},"h":{},"scale":{},"drawn":true,"damage":{}}})",
        runtime_->now_ms(), image.size.width, image.size.height, plan_->scale,
        damage_json(damage)));

    if (config_->js) print_paint(*frames_, *font_, document_->layout_stats());
    std::cout << std::format(R"({{"type":"snapshot","pixels":[{},{}]}})", image.size.width,
                             image.size.height)
              << '\n';

    return {};
  }

  std::expected<SnapReply, std::string> pixels(const SnapRequest& request) override {
    if (request.scene) remove_scene_file(*request.scene);

    if (auto ready = ensure_renderer(); !ready) return std::unexpected(ready.error());

    if (!frames_) frames_.emplace(document_, font_, renderer_.get());

    if (request.cold) frames_->forget_damage();
    const bool kept = frames_->kept();
    FrameSpec frame = spec(true);

    frame.cull = request.cull;
    auto drawn = frames_->draw(frame);

    if (!drawn) return std::unexpected(one_line(drawn.error()));

    if (const std::string gpu_error = renderer_->first_error(); !gpu_error.empty()) {
      return std::unexpected(one_line("GPU error: " + gpu_error));
    }

    if (!drawn->has_value()) return std::unexpected("the frame was not captured");
    const gpu::Image& image = **drawn;

    if (auto saved = save_pixels(request, image); !saved) return std::unexpected(saved.error());
    auto scene = save_scene(request, *frames_);

    if (!scene) return std::unexpected(scene.error());

    return SnapReply{
        .sha256 = image::sha256_hex(image.rgba),
        .size = image.size,
        .damage = std::string(damage_name(frames_->last_damage_info())),
        .batch = std::string(batch_name(frames_->last_paint().batch_how)),
        .kept = kept,
        .scene = *scene,
    };
  }

  /** One frame as a window draws it, without a capture (the update benchmark). */
  void draw() {
    if (auto ready = ensure_renderer(); !ready) {
      std::cerr << ready.error() << '\n';

      return;
    }

    if (!frames_) frames_.emplace(document_, font_, renderer_.get());

    if (const auto drawn = frames_->draw(spec(false)); !drawn) std::cerr << drawn.error() << '\n';
  }

 private:
  FrameSpec spec(bool capture) const {
    return {
        .width = plan_->size.width,
        .height = plan_->size.height,
        .scale = plan_->scale,
        .clear = config_->background,
        .capture = capture,
        .cull = flags_->cull,
        .track_damage = capture,
    };
  }

  static std::string_view damage_name(const tree::DamageInfo& info) {
    if (info.whole) return "whole";

    return info.full ? "full" : "incremental";
  }

  static std::string_view batch_name(tree::BatchHow how) {
    switch (how) {
      case tree::BatchHow::kNone:
        return "none";
      case tree::BatchHow::kRebuilt:
        return "rebuilt";
      case tree::BatchHow::kPatched:
        return "patched";
      case tree::BatchHow::kReused:
        return "reused";
    }

    return "none";
  }

  /** The PNG and the raw bytes a `snap` step was asked to keep (the evidence of a failure). */
  static Outcome save_pixels(const SnapRequest& request, const gpu::Image& image) {
    if (request.png) {
      if (auto saved = image::write_png(*request.png, image.size, image.rgba); !saved) {
        return std::unexpected(one_line(saved.error()));
      }
    }

    if (request.raw) {
      std::ofstream out(*request.raw, std::ios::binary);

      // SAFETY: a uint8_t buffer is written as chars, which have the same size and alignment.
      out.write(reinterpret_cast<const char*>(image.rgba.data()),
                static_cast<std::streamsize>(image.rgba.size()));
      out.flush();

      if (!out) return std::unexpected("cannot write " + request.raw->string());
    }

    return {};
  }

  /** The scene file a `snap` step asked for, of the frame just drawn, and what paint counted in it;
   * nothing when it asked for none. */
  std::expected<std::optional<SceneCounts>, std::string> save_scene(
      const SnapRequest& request, const FrameRenderer& frames) const {
    if (!request.scene) return std::nullopt;

    // The draw was tracked and succeeded, so the frame it painted is the one now kept.
    if (auto saved = write_scene_file(*request.scene, frames.kept_frame(), font_->atlas(),
                                      frames.uploaded_atlas_version());
        !saved) {
      return std::unexpected(one_line(saved.error()));
    }

    const tree::PaintStats& paint = frames.last_paint();

    return SceneCounts{.rects = paint.rects, .glyphs = paint.glyphs, .runs = paint.runs_before};
  }

  Outcome ensure_renderer() {
    if (renderer_) return {};
    auto made = gpu::Renderer::create_offscreen();

    if (!made) {
      no_adapter_ = made.error().starts_with("no GPU adapter");

      return std::unexpected(one_line(made.error()));
    }

    renderer_ = std::move(*made);
    const gpu::AdapterInfo& adapter = renderer_->adapter();

    std::cerr << config_->name << ": adapter " << adapter.description << " (" << adapter.kind
              << ", " << adapter.backend << ")\n";

    return {};
  }

  const AppConfig* config_;
  const RunPlan* plan_;
  const Flags* flags_;
  text::FontEngine* font_;
  tree::Document* document_;
  Driver* runtime_;
  std::optional<FrameRenderer> frames_;
  std::unique_ptr<gpu::Renderer> renderer_;
  bool no_adapter_ = false;
};

/** Prints the node at a point as one JSON line: its key (null when it has none) and its id. */
void print_hit(const tree::Document& document, Point at) {
  const auto hit = tree::hit_test(document.tree(), document.live_slots(), at.x, at.y);
  const tree::Node* node = hit ? document.tree().node(hit->index) : nullptr;
  const std::string* key = node != nullptr ? node->props.str(tree::PropId::kKey) : nullptr;

  std::cout << R"({"type":"hit","x":)" << at.x << R"(,"y":)" << at.y << R"(,"key":)";

  if (key != nullptr) {
    std::cout << tree::json_string(*key);
  } else {
    std::cout << "null";
  }

  std::cout << R"(,"id":)" << (hit ? std::to_string(hit->id) : std::string("null")) << "}\n";
}

/** Everything a headless run holds: fonts, trace, the document and the driver on a virtual clock.
 */
struct HeadlessRun {
  explicit HeadlessRun(const DocumentSizes& run_sizes)
      : sizes(run_sizes),
        document(std::make_unique<tree::Document>(run_sizes.op_words, run_sizes.string_bytes)) {}

  DocumentSizes sizes;
  std::unique_ptr<text::FontEngine> font;
  std::unique_ptr<TraceWriter> trace;
  /** The app's document; a --dev --drive reload replaces it. */
  std::unique_ptr<tree::Document> document;
  /** Only for --drive with --dev: what a `reload-check` step looks at. */
  std::unique_ptr<DevWatch> dev;
  VirtualClock clock;
  /** No real service runs headless: the answers come from --services, or every call fails. */
  std::unique_ptr<services::Fixture> services = std::make_unique<services::Fixture>();
  MadeDriver made;
};

/** Before the bundle is read, so a write while the app starts is seen as a change. */
std::unique_ptr<DevWatch> make_dev_watch(const AppConfig& config, const Flags& flags) {
  if (!flags.drive || !flags.dev || !config.js) return nullptr;

  return std::make_unique<DevWatch>(flags.bundle.value_or(config.bundle), flags.dev_parent);
}

/** Opens what the flags name for the run to read or write: the trace and the service answers. */
std::expected<void, std::string> open_files(const Flags& flags, HeadlessRun& run) {
  if (flags.trace) {
    auto opened = TraceWriter::open(*flags.trace);

    if (!opened) return std::unexpected(opened.error());
    run.trace = std::move(*opened);
  }

  if (!flags.services) return {};
  auto fixture = services::Fixture::load(*flags.services);

  if (!fixture) {
    return std::unexpected("--services " + flags.services->string() + ": " + fixture.error());
  }

  run.services = std::move(*fixture);

  return {};
}

std::expected<std::unique_ptr<HeadlessRun>, int> start_run(const AppConfig& config,
                                                           const Flags& flags,
                                                           const RunPlan& plan) {
  auto font = load_fonts(config, plan);

  if (!font) return std::unexpected(fail(config, one_line(font.error()), kExitFailed));

  auto run = std::make_unique<HeadlessRun>(document_sizes(config, flags));

  run->font = std::make_unique<text::FontEngine>(std::move(*font));

  run->dev = make_dev_watch(config, flags);

  if (auto opened = open_files(flags, *run); !opened) {
    return std::unexpected(fail(config, one_line(opened.error()), kExitUsage));
  }

  const DriverContext context{
      .document = run->document.get(),
      .clock = &run->clock,
      .virtual_clock = &run->clock,
      .trace = run->trace.get(),
      .flags = &flags,
      .scene = plan.scene,
      .services = run->services.get(),
  };

  auto made = make_driver(config, context);

  if (!made) return std::unexpected(fail(config, one_line(made.error()), kExitFailed));
  run->made = std::move(*made);
  Driver& driver = *run->made.driver;

  driver.set_viewport(run->font.get(), plan.size.width, plan.size.height);

  if (auto mounted = driver.mount(); !mounted) {
    const std::string reason =
        config.js ? mounted.error() : "the scene was refused: " + mounted.error();

    return std::unexpected(fail(config, one_line(reason), kExitFailed));
  }

  if (flags.at) {
    if (auto moved = driver.advance_to(*flags.at); !moved) {
      return std::unexpected(fail(config, one_line("--at: " + moved.error()), kExitFailed));
    }
  }

  return run;
}

int run_script_file(const AppConfig& config, const RunPlan& plan, const ParsedScript& script,
                    const HeadlessRun& run, OffscreenFrames& frames) {
  const ScriptEnv env{
      .runtime = run.made.driver.get(),
      .document = run.document.get(),
      .font = run.font.get(),
      .size = plan.size,
      .frames = &frames,
      .out = &std::cout,
  };

  if (auto ran = run_script(script, env); !ran) {
    return fail(config, one_line(ran.error()), frames.no_adapter() ? kExitUsage : kExitFailed);
  }

  return 0;
}

/** Writes one picture and one tree, each when its path was given. */
int write_outputs(const AppConfig& config, const std::optional<std::filesystem::path>& snap,
                  const std::optional<std::filesystem::path>& tree_path, const HeadlessRun& run,
                  OffscreenFrames& frames) {
  if (snap) {
    if (auto drawn = frames.snap(*snap); !drawn) {
      const bool usage = frames.no_adapter();

      return fail(config, one_line(usage ? "--snap: " + drawn.error() : drawn.error()),
                  usage ? kExitUsage : kExitFailed);
    }
  }

  if (tree_path) {
    std::filesystem::create_directories(tree_path->parent_path());

    if (auto written = write_tree(*tree_path, *run.document); !written) {
      return fail(config, one_line(written.error()), kExitFailed);
    }
  }

  return 0;
}

/** The reactive update: the host calls one JS function between two frames, and the next outputs. */
int run_update(const AppConfig& config, const Flags& flags, const HeadlessRun& run,
               OffscreenFrames& frames) {
  Driver& driver = *run.made.driver;

  if (auto called = driver.call_update(); !called) {
    return fail(config, one_line(called.error()), kExitFailed);
  }

  return write_outputs(config, flags.after_snap, flags.after_tree, run, frames);
}

/** The JS update benchmark: the same frame as a window's, one update per frame. */
int run_bench_updates(const AppConfig& config, const Flags& flags, const HeadlessRun& run,
                      OffscreenFrames& frames) {
  const auto drawn = run.made.driver->bench_updates(flags.bench_updates, [&] { frames.draw(); });

  if (!drawn) return fail(config, one_line(drawn.error()), kExitFailed);

  return 0;
}

/** What follows the plain outputs: the hit report, the update, the bench, and the verdict. */
int finish_run(const AppConfig& config, const Flags& flags, const HeadlessRun& run,
               OffscreenFrames& frames) {
  if (flags.hit) print_hit(*run.document, *flags.hit);

  if (flags.after_snap || flags.after_tree) {
    if (const int code = run_update(config, flags, run, frames); code != 0) return code;
  }

  if (flags.bench_updates != 0) {
    if (const int code = run_bench_updates(config, flags, run, frames); code != 0) return code;
  }

  if (const std::string gpu_error = frames.gpu_error(); !gpu_error.empty()) {
    return fail(config, one_line("GPU error: " + gpu_error), kExitFailed);
  }

  return run.made.driver->error_count() == 0 ? 0 : kExitFailed;
}

/** What a `reload-check` step does: the window's --dev deadline (dev_poll), then the run draws and
 * reads the new document. */
std::function<ReloadReply()> reload_check(HeadlessRun& run, OffscreenFrames& frames) {
  return [&run, &frames] -> ReloadReply {
    DevCheck checked = dev_poll(*run.dev, *run.made.driver, run.sizes);
    const std::uint64_t bytes = run.dev->seen_bytes();

    if (checked.poll != DevPoll::kReloaded) {
      return {.poll = checked.poll, .document = nullptr, .bundle_bytes = bytes};
    }

    std::unique_ptr<tree::Document> old = std::move(run.document);

    run.document = std::move(checked.fresh);
    // The text engine's lines and atlas were made for the old tree's nodes.
    run.font->reset_text();
    frames.set_document(run.document.get());
    retire_document(std::move(old));

    return {.poll = checked.poll, .document = run.document.get(), .bundle_bytes = bytes};
  };
}

/** --drive: the steps come from stdin; the rest of the run is the same as a script's. */
int run_drive_steps(const AppConfig& config, const Flags& flags, const RunPlan& plan,
                    HeadlessRun& run, OffscreenFrames& frames) {
  const DriveEnv env{
      .script =
          {
              .runtime = run.made.driver.get(),
              .document = run.document.get(),
              .font = run.font.get(),
              .size = plan.size,
              .frames = &frames,
              .out = &std::cout,
          },
      .in = &std::cin,
      .reload = run.dev ? reload_check(run, frames) : std::function<ReloadReply()>(),
  };

  const std::size_t failed = run_drive(env);
  const int code = finish_run(config, flags, run, frames);

  return failed != 0 ? kExitFailed : code;
}

}  // namespace

int run_headless(const AppConfig& config, const Flags& flags, const RunPlan& plan) {
  std::optional<ParsedScript> script;

  if (flags.script) {
    auto loaded = load_script(*flags.script);

    if (!loaded) return fail(config, one_line(loaded.error()), kExitUsage);
    script = std::move(*loaded);
  }

  auto started = start_run(config, flags, plan);

  if (!started) return started.error();
  HeadlessRun& run = **started;

  // A tree-only run lays out here. With --snap the frame renderer lays out itself, at the same
  // size, so both paths give the same rects.
  run.document->update_layout(*run.font, plan.size.width, plan.size.height);

  OffscreenFrames frames(&config, &plan, &flags, run.document.get(), run.font.get(),
                         run.made.driver.get());

  if (script) {
    if (const int code = run_script_file(config, plan, *script, run, frames); code != 0) {
      return code;
    }

    run.document->update_layout(*run.font, plan.size.width, plan.size.height);
  }

  if (flags.drive) return run_drive_steps(config, flags, plan, run, frames);

  if (const int code = write_outputs(config, flags.snap, flags.tree, run, frames); code != 0) {
    return code;
  }

  return finish_run(config, flags, run, frames);
}

}  // namespace scx::detail
