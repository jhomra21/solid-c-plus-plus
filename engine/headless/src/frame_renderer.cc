#include "scx/headless/frame_renderer.h"

#include <algorithm>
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

std::expected<std::optional<gpu::Image>, std::string> FrameRenderer::draw(const FrameSpec& spec) {
  startup::mark("frame_begin");
  document_->update_layout(*font_, spec.width, spec.height);
  startup::mark("layout_done");

  const gpu::Scene scene =
      tree::paint(document_->tree(), *font_, device_size(spec.width, spec.height, spec.scale),
                  spec.scale, spec.clear);

  startup::mark("paint_done");

  const text::AtlasView atlas = font_->atlas();

  if (atlas.version != atlas_version_) {
    atlas_version_ = atlas.version;

    if (auto uploaded = renderer_->upload_atlas(atlas.size, atlas.pixels); !uploaded) {
      return std::unexpected(uploaded.error());
    }
  }

  return renderer_->render(scene, spec.capture);
}

}  // namespace scx::headless
