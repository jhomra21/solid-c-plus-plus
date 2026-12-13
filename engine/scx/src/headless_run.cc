#include <format>
#include <fstream>
#include <iostream>

#include "runner.h"
#include "scx/frame_renderer.h"
#include "scx/gpu/renderer.h"
#include "scx/image/png.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/reason.h"

namespace scx::detail {

namespace {

/** How a failure to get an offscreen renderer maps to an exit code: no adapter is a request that
 * cannot be honored. */
int renderer_failure(const AppConfig& config, const std::string& message) {
  const bool no_adapter = message.starts_with("no GPU adapter");

  return fail(config, one_line(no_adapter ? "--snap: " + message : message),
              no_adapter ? kExitUsage : kExitFailed);
}

std::expected<void, std::string> build_document(tree::Document& document,
                                                const tree::Element& root) {
  const tree::ApplyResult result = tree::build(document, root);

  if (result.status == tree::ApplyStatus::kApplied) return {};

  return std::unexpected(std::string("the scene was refused: ") +
                         std::string(tree::reason_name(result.reason)) + ": " + result.detail);
}

std::expected<void, std::string> write_tree(const std::filesystem::path& path,
                                            const tree::Document& document) {
  std::ofstream out(path, std::ios::binary);

  out << tree::dump_json(document.tree());
  out.flush();

  if (!out) return std::unexpected("cannot write " + path.string());

  return {};
}

int snapshot(const AppConfig& config, const std::filesystem::path& snap, const RunPlan& plan,
             tree::Document& document, text::FontEngine& font) {
  auto renderer = gpu::Renderer::create_offscreen();

  if (!renderer) return renderer_failure(config, renderer.error());
  const gpu::AdapterInfo& adapter = (*renderer)->adapter();

  std::cerr << config.name << ": adapter " << adapter.description << " (" << adapter.kind << ", "
            << adapter.backend << ")\n";
  FrameRenderer frames(&document, &font, renderer->get());

  auto drawn = frames.draw({
      .width = plan.size.width,
      .height = plan.size.height,
      .scale = plan.scale,
      .clear = config.background,
      .capture = true,
  });

  if (!drawn) return fail(config, one_line(drawn.error()), kExitFailed);

  if (const std::string gpu_error = (*renderer)->first_error(); !gpu_error.empty()) {
    return fail(config, one_line("GPU error: " + gpu_error), kExitFailed);
  }

  if (!drawn->has_value()) return fail(config, "the frame was not captured", kExitFailed);
  const gpu::Image& image = **drawn;

  if (auto saved = image::write_png(snap, image.size, image.rgba); !saved) {
    return fail(config, one_line(saved.error()), kExitFailed);
  }

  std::cout << std::format(R"({{"type":"snapshot","pixels":[{},{}]}})", image.size.width,
                           image.size.height)
            << '\n';

  return 0;
}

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

}  // namespace

int run_headless(const AppConfig& config, const Flags& flags, const RunPlan& plan) {
  auto font = load_fonts(config, plan);

  if (!font) return fail(config, one_line(font.error()), kExitFailed);
  tree::Document document;

  if (auto built = build_document(document, config.build(plan.scene)); !built) {
    return fail(config, one_line(built.error()), kExitFailed);
  }

  // A tree-only run lays out here. With --snap the frame renderer lays out itself, at the same
  // size, so both paths give the same rects.
  document.update_layout(*font, plan.size.width, plan.size.height);

  if (flags.snap) {
    if (const int code = snapshot(config, *flags.snap, plan, document, *font); code != 0)
      return code;
  }

  if (flags.tree) {
    if (auto written = write_tree(*flags.tree, document); !written) {
      return fail(config, one_line(written.error()), kExitFailed);
    }
  }

  if (flags.hit) print_hit(document, *flags.hit);

  return 0;
}

}  // namespace scx::detail
