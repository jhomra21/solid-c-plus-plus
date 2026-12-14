#include <format>
#include <fstream>
#include <iostream>
#include <optional>

#include "app_runtime.h"
#include "runner.h"
#include "script.h"
#include "scx/frame_renderer.h"
#include "scx/gpu/renderer.h"
#include "scx/image/png.h"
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

/** Draws the current tree offscreen, on the first use creating the renderer (one adapter line). */
class OffscreenFrames final : public FrameSink {
 public:
  OffscreenFrames(const AppConfig* config, const RunPlan* plan, tree::Document* document,
                  text::FontEngine* font, Runtime* runtime)
      : config_(config), plan_(plan), font_(font), document_(document), runtime_(runtime) {}

  /** A request the machine cannot honor (no GPU adapter) rather than a failure of the run. */
  bool no_adapter() const { return no_adapter_; }

  Outcome snap(const std::filesystem::path& path) override {
    if (auto ready = ensure_renderer(); !ready) return ready;

    // One renderer for the whole run: a snapshot after a change reports what the change damaged.
    if (!frames_) frames_.emplace(document_, font_, renderer_.get());

    auto drawn = frames_->draw({
        .width = plan_->size.width,
        .height = plan_->size.height,
        .scale = plan_->scale,
        .clear = config_->background,
        .capture = true,
        .track_damage = true,
    });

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
    std::cout << std::format(R"({{"type":"snapshot","pixels":[{},{}]}})", image.size.width,
                             image.size.height)
              << '\n';

    return {};
  }

 private:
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
  text::FontEngine* font_;
  tree::Document* document_;
  Runtime* runtime_;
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

/** Everything a headless run holds: fonts, trace, the document and the runtime on a virtual clock.
 */
struct HeadlessRun {
  explicit HeadlessRun(std::size_t op_words) : document(op_words) {}

  std::unique_ptr<text::FontEngine> font;
  std::unique_ptr<TraceWriter> trace;
  tree::Document document;
  std::unique_ptr<AppInstance> app;
  VirtualClock clock;
  std::unique_ptr<Runtime> runtime;
};

std::expected<std::unique_ptr<HeadlessRun>, int> start_run(const AppConfig& config,
                                                           const Flags& flags,
                                                           const RunPlan& plan) {
  auto font = load_fonts(config, plan);

  if (!font) return std::unexpected(fail(config, one_line(font.error()), kExitFailed));

  auto run =
      std::make_unique<HeadlessRun>(flags.op_words != 0 ? flags.op_words : tree::kDefaultOpWords);

  run->font = std::make_unique<text::FontEngine>(std::move(*font));

  if (flags.trace) {
    auto opened = TraceWriter::open(*flags.trace);

    if (!opened) return std::unexpected(fail(config, one_line(opened.error()), kExitUsage));
    run->trace = std::move(*opened);
  }

  run->app = config.make_app(plan.scene);
  run->runtime = std::make_unique<Runtime>(&run->document, run->app.get(), &run->clock, &run->clock,
                                           run->trace.get());
  run->runtime->set_viewport(run->font.get(), plan.size.width, plan.size.height);

  if (auto mounted = run->runtime->mount(); !mounted) {
    return std::unexpected(
        fail(config, one_line("the scene was refused: " + mounted.error()), kExitFailed));
  }

  if (flags.at) {
    if (auto moved = run->runtime->advance_to(*flags.at); !moved) {
      return std::unexpected(fail(config, one_line("--at: " + moved.error()), kExitFailed));
    }
  }

  return run;
}

int run_script_file(const AppConfig& config, const RunPlan& plan, const ParsedScript& script,
                    HeadlessRun& run, OffscreenFrames& frames) {
  const ScriptEnv env{
      .runtime = run.runtime.get(),
      .document = &run.document,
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

int write_outputs(const AppConfig& config, const Flags& flags, const HeadlessRun& run,
                  OffscreenFrames& frames) {
  if (flags.snap) {
    if (auto drawn = frames.snap(*flags.snap); !drawn) {
      const bool usage = frames.no_adapter();

      return fail(config, one_line(usage ? "--snap: " + drawn.error() : drawn.error()),
                  usage ? kExitUsage : kExitFailed);
    }
  }

  if (flags.tree) {
    if (auto written = write_tree(*flags.tree, run.document); !written) {
      return fail(config, one_line(written.error()), kExitFailed);
    }
  }

  if (flags.hit) print_hit(run.document, *flags.hit);

  return 0;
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
  run.document.update_layout(*run.font, plan.size.width, plan.size.height);
  OffscreenFrames frames(&config, &plan, &run.document, run.font.get(), run.runtime.get());

  if (script) {
    if (const int code = run_script_file(config, plan, *script, run, frames); code != 0) {
      return code;
    }

    run.document.update_layout(*run.font, plan.size.width, plan.size.height);
  }

  return write_outputs(config, flags, run, frames);
}

}  // namespace scx::detail
