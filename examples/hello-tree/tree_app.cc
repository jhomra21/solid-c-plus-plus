#include "tree_app.h"

#include <fstream>
#include <iostream>

#include "scene.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"
#include "scx/tree/reason.h"

namespace scx::hello_tree {

bool build_document(tree::Document& document, std::string& error) {
  const tree::ApplyResult result = tree::build(document, scene());

  if (result.status == tree::ApplyStatus::kApplied) return true;
  error = std::string("the scene was refused: ") + std::string(tree::reason_name(result.reason)) +
          ": " + result.detail;

  return false;
}

namespace {

int fail(const std::string& message) {
  std::cerr << "scx-hello-tree: " << message << '\n';

  return 1;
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

  std::cout << R"({"type":"snapshot","pixels":[)" << image.size.width << ',' << image.size.height
            << "]}\n";

  return 0;
}

}  // namespace

int run_headless(const Options& options) {
  auto font = text::FontEngine::load(options.font);

  if (!font) return fail(font.error());
  auto renderer = gpu::Renderer::create_offscreen();

  if (!renderer) return fail(renderer.error());
  const gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << "scx-hello-tree: adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  tree::Document document(options.op_words);
  std::string error;

  if (!build_document(document, error)) return fail(error);
  headless::FrameRenderer frames(&document, &*font, renderer->get());

  auto drawn = frames.draw({
      .width = options.width,
      .height = options.height,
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

TreeApp::TreeApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font)
    : options_(std::move(options)),
      renderer_(std::move(renderer)),
      font_(std::move(font)),
      document_(options_.op_words),
      frames_(&document_, &font_, renderer_.get()) {}

bool TreeApp::ready(platform::Window& window, std::string& error) {
  document_.set_change_listener([&window] { window.invalidate(); });

  return build_document(document_, error);
}

int TreeApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;
  const std::string error = renderer_->first_error();

  if (error.empty()) return 0;
  std::cerr << "scx-hello-tree: GPU error: " << error << '\n';

  return 1;
}

void TreeApp::on_event(platform::Window& window, const platform::Event& event) {
  if (event.kind == platform::EventKind::kCloseRequested) {
    window.request_close();
  } else if (event.kind == platform::EventKind::kResized) {
    renderer_->resize(event.metrics.pixels);
  }
}

void TreeApp::on_frame(platform::Window& window) {
  const platform::WindowMetrics metrics = window.metrics();

  auto drawn = frames_.draw({
      .width = metrics.logical_width,
      .height = metrics.logical_height,
      .scale = metrics.scale,
      .clear = kBackground,
  });

  if (!drawn) {
    std::cerr << "scx-hello-tree: " << drawn.error() << '\n';
    exit_code_ = 1;
    window.request_close();

    return;
  }

  ++frames_drawn_;

  // A run limited to N frames keeps asking for the next one, since the loop draws on demand.
  if (options_.frames == 0) return;

  if (frames_drawn_ >= options_.frames) {
    window.request_close();
  } else {
    window.invalidate();
  }
}

}  // namespace scx::hello_tree
