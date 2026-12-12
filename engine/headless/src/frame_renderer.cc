#include "scx/headless/frame_renderer.h"

#include <algorithm>
#include <chrono>
#include <cmath>

#include "scx/core/startup_trace.h"
#include "scx/tree/paint.h"

namespace scx::headless {

PixelSize device_size(float width, float height, float scale) {
  const auto side = [scale](float logical) {
    return static_cast<std::uint32_t>(std::max(1.0F, std::round(logical * scale)));
  };

  return {.width = side(width), .height = side(height)};
}

namespace {

std::int64_t nanoseconds_between(std::chrono::steady_clock::time_point from,
                                 std::chrono::steady_clock::time_point to) {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(to - from).count();
}

}  // namespace

std::expected<std::optional<gpu::Image>, std::string> FrameRenderer::draw(const FrameSpec& spec) {
  startup::mark("frame_begin");
  const auto started = std::chrono::steady_clock::now();

  document_->update_layout(*font_, spec.width, spec.height);
  const auto laid_out = std::chrono::steady_clock::now();

  startup::mark("layout_done");

  const gpu::Scene scene = tree::paint(document_->tree(), document_->live_slots(), *font_,
                                       device_size(spec.width, spec.height, spec.scale), spec.scale,
                                       spec.clear, {.cull = spec.cull, .stats = &paint_stats_});

  const auto painted = std::chrono::steady_clock::now();

  times_.layout_ns = nanoseconds_between(started, laid_out);
  times_.paint_ns = nanoseconds_between(laid_out, painted);
  startup::mark("paint_done");

  const text::AtlasView atlas = font_->atlas();

  if (atlas.version != atlas_version_) {
    atlas_version_ = atlas.version;

    if (auto uploaded = renderer_->upload_atlas(atlas.size, atlas.pixels); !uploaded) {
      return std::unexpected(uploaded.error());
    }
  }

  auto rendered = renderer_->render(scene, spec.capture);

  times_.render_ns = nanoseconds_between(painted, std::chrono::steady_clock::now());

  return rendered;
}

}  // namespace scx::headless
