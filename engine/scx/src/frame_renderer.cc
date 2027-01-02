#include "scx/frame_renderer.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <string_view>

#include "scx/core/planted.h"
#include "scx/core/startup_trace.h"
#include "scx/tree/paint.h"

namespace scx {

PixelSize device_size(float width, float height, float scale) {
  const auto side = [scale](float logical) {
    return static_cast<std::uint32_t>(std::max(1.0F, std::round(logical * scale)));
  };

  return {.width = side(width), .height = side(height)};
}

namespace {

tree::BatchMode batch_mode_from_environment() {
  const char* named = std::getenv("SCX_BATCH");

  if (named == nullptr) return tree::BatchMode::kAuto;
  const std::string_view value(named);

  if (value == "on") return tree::BatchMode::kOn;

  return value == "off" ? tree::BatchMode::kOff : tree::BatchMode::kAuto;
}

/** SCX_DAMAGE_CHECK=1 turns on the damage checking mode (tree/retained_paint.h): off by default. */
bool damage_check_from_environment() {
  const char* named = std::getenv("SCX_DAMAGE_CHECK");

  return named != nullptr && std::string_view(named) == "1";
}

std::int64_t nanoseconds_between(std::chrono::steady_clock::time_point from,
                                 std::chrono::steady_clock::time_point to) {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(to - from).count();
}

}  // namespace

FrameRenderer::FrameRenderer(tree::Document* document, text::FontEngine* font,
                             gpu::Renderer* renderer)
    : document_(document),
      font_(font),
      renderer_(renderer),
      retained_(batch_mode_from_environment(), damage_check_from_environment()) {}

void FrameRenderer::set_document(tree::Document* document) {
  document_ = document;

  if (!planted::active(planted::kReloadKeepsPaintDocument)) retained_.detach();
}

std::expected<void, std::string> FrameRenderer::upload_atlas(const text::AtlasView& atlas) {
  if (atlas.version == atlas_version_) return {};
  atlas_version_ = atlas.version;

  return renderer_->upload_atlas(atlas.size, atlas.pixels);
}

std::expected<const gpu::Scene*, std::string> FrameRenderer::checked_scene() {
  const gpu::Scene& scene = retained_.scene();

  if (std::string problem = retained_.check_scene(); !problem.empty()) {
    retained_.forget();

    return std::unexpected(std::move(problem));
  }

  return &scene;
}

std::expected<void, std::string> FrameRenderer::compare_with_kept(
    const FrameSpec& spec, const text::AtlasView& atlas,
    std::chrono::steady_clock::time_point painted) {
  damage_.rect = retained_.compare();
  times_.damage_ns = nanoseconds_between(painted, std::chrono::steady_clock::now());

  if (std::string problem = retained_.check(); !problem.empty()) {
    retained_.forget();

    return std::unexpected(std::move(problem));
  }

  // A new atlas version may have put other glyphs under the same coordinates: draw then too.
  damage_.drawn =
      !damage_.rect.empty() || spec.capture || spec.force || atlas.version != atlas_version_;

  return {};
}

std::expected<std::optional<gpu::Image>, std::string> FrameRenderer::draw(const FrameSpec& spec) {
  startup::mark("frame_begin");
  const auto started = std::chrono::steady_clock::now();

  font_->expect_scale(spec.scale);
  document_->update_layout(*font_, spec.width, spec.height);
  const auto laid_out = std::chrono::steady_clock::now();

  startup::mark("layout_done");

  retained_.paint(*document_, *font_, device_size(spec.width, spec.height, spec.scale), spec.scale,
                  spec.clear, spec.cull);

  const auto painted = std::chrono::steady_clock::now();

  times_.layout_ns = nanoseconds_between(started, laid_out);
  times_.paint_ns = nanoseconds_between(laid_out, painted);
  startup::mark("paint_done");

  const text::AtlasView atlas = font_->atlas();

  times_.damage_ns = 0;
  damage_ = {};

  if (spec.track_damage) {
    if (auto compared = compare_with_kept(spec, atlas, painted); !compared) {
      return std::unexpected(compared.error());
    }
  }

  if (!damage_.drawn) {
    times_.render_ns = 0;
    retained_.keep();

    return std::optional<gpu::Image>();
  }

  // Batching is part of making the scene, so paint_ns counts it, as it always has.
  const auto scene = checked_scene();

  if (!scene) return std::unexpected(scene.error());
  const auto rendering = std::chrono::steady_clock::now();

  times_.paint_ns += retained_.stats().batch_ns;

  if (auto uploaded = upload_atlas(atlas); !uploaded) return std::unexpected(uploaded.error());

  auto rendered = renderer_->render(**scene, spec.capture);

  times_.render_ns = nanoseconds_between(rendering, std::chrono::steady_clock::now());

  if (spec.track_damage && rendered) {
    retained_.keep();
  } else {
    retained_.forget();
  }

  return rendered;
}

}  // namespace scx
