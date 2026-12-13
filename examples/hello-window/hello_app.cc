#include "hello_app.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <format>
#include <iostream>

#include "scx/core/color.h"
#include "scx/image/png.h"

namespace scx::hello {

namespace {

constexpr Color kBackground = rgb(0x16181d);
constexpr Color kPanel = rgb(0x3b82f6);
constexpr Color kWhite = rgb(0xffffff);
constexpr Rect kPanelRect{.x = 220, .y = 170, .width = 360, .height = 160};
constexpr float kPanelRadius = 16;
constexpr float kTextSize = 24;
constexpr float kTextInset = 24;
constexpr std::uint32_t kTextWeight = 400;
constexpr std::string_view kLabel = "Hello from scx";

std::string rgba_json(const gpu::Image& image, std::uint32_t x, std::uint32_t y) {
  const std::size_t offset = ((static_cast<std::size_t>(y) * image.size.width) + x) * 4;

  return std::format("[{},{},{},{}]", image.rgba.at(offset), image.rgba.at(offset + 1),
                     image.rgba.at(offset + 2), image.rgba.at(offset + 3));
}

std::uint32_t device_coordinate(float logical, float scale, std::uint32_t limit) {
  const auto pixel = static_cast<std::int64_t>(std::lround(logical * scale));

  return static_cast<std::uint32_t>(
      std::clamp<std::int64_t>(pixel, 0, static_cast<std::int64_t>(limit) - 1));
}

void print_probe(const Probe& probe, const gpu::Image& image, float scale) {
  const std::uint32_t px = device_coordinate(probe.x, scale, image.size.width);
  const std::uint32_t py = device_coordinate(probe.y, scale, image.size.height);

  std::cout << std::format(
      "{{\"type\":\"probe\",\"x\":{},\"y\":{},\"px\":{},\"py\":{},\"rgba\":{}}}\n", probe.x,
      probe.y, px, py, rgba_json(image, px, py));
}

gpu::Rgba8 to_rgba8(const Color& color) {
  const auto byte = [](float channel) {
    return static_cast<std::uint8_t>(std::lround(std::clamp(channel, 0.0F, 1.0F) * 255.0F));
  };

  return {.r = byte(color.r), .g = byte(color.g), .b = byte(color.b), .a = byte(color.a)};
}

gpu::PaintInstance scaled_panel(float scale) {
  return {
      .rect =
          {
              .x = kPanelRect.x * scale,
              .y = kPanelRect.y * scale,
              .width = kPanelRect.width * scale,
              .height = kPanelRect.height * scale,
          },
      .radii =
          {
              .x = kPanelRadius * scale,
              .y = kPanelRadius * scale,
              .z = kPanelRadius * scale,
              .w = kPanelRadius * scale,
          },
      .fill = to_rgba8(kPanel),
  };
}

}  // namespace

HelloApp::HelloApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font)
    : options_(std::move(options)), renderer_(std::move(renderer)), font_(std::move(font)) {}

int HelloApp::exit_code() const {
  if (exit_code_ != 0) return exit_code_;
  const std::string error = renderer_->first_error();

  if (error.empty()) return 0;
  std::cerr << "scx-hello-window: GPU error: " << error << '\n';

  return 1;
}

void HelloApp::fail(platform::Window& window, const std::string& message) {
  std::cerr << "scx-hello-window: " << message << '\n';
  exit_code_ = 1;
  window.request_close();
}

void HelloApp::on_event(platform::Window& window, const platform::Event& event) {
  if (event.kind == platform::EventKind::kCloseRequested) {
    window.request_close();
  } else if (event.kind == platform::EventKind::kResized) {
    renderer_->resize(event.metrics.pixels);
  }
}

std::expected<void, std::string> HelloApp::sync_atlas() {
  const text::AtlasView atlas = font_.atlas();

  if (atlas.version == atlas_version_) return {};
  atlas_version_ = atlas.version;

  return renderer_->upload_atlas(atlas.size, atlas.pixels);
}

gpu::Scene HelloApp::build_scene(const platform::WindowMetrics& metrics) {
  const float scale = metrics.scale;
  gpu::Scene scene{.viewport = metrics.pixels, .clear = kBackground};

  scene.rects.push_back(scaled_panel(scale));

  if (!layout_ || layout_scale_ != scale) {
    auto shaped = font_.shape(kLabel, kTextSize * scale, kTextWeight);

    if (!shaped) {
      std::cerr << "scx-hello-window: " << shaped.error() << '\n';
      exit_code_ = 1;

      return scene;
    }

    layout_ = **shaped;
    layout_scale_ = scale;
  }

  const float origin_x = (kPanelRect.x + kTextInset) * scale;
  const float baseline = ((kPanelRect.y + kTextInset) * scale) + layout_->ascent;

  for (const text::GlyphQuad& glyph : layout_->glyphs) {
    Rect rect = glyph.rect;

    rect.x += origin_x;
    rect.y += baseline;
    scene.glyphs.push_back({.rect = rect, .uv = glyph.uv, .color = to_rgba8(kWhite)});
  }

  return scene;
}

std::expected<void, std::string> HelloApp::finish(const gpu::Image& image,
                                                  const platform::WindowMetrics& metrics) const {
  std::cout << std::format("{{\"type\":\"window\",\"scale\":{},\"pixels\":[{},{}]}}\n",
                           metrics.scale, image.size.width, image.size.height);

  for (const Probe& probe : options_.probes) print_probe(probe, image, metrics.scale);

  if (!options_.screenshot) return {};

  return image::write_png(*options_.screenshot, image.size, image.rgba);
}

void HelloApp::on_frame(platform::Window& window) {
  const platform::WindowMetrics metrics = window.metrics();
  const bool last = options_.frames != 0 && frames_drawn_ + 1 == options_.frames;

  if (auto synced = sync_atlas(); !synced) {
    fail(window, synced.error());

    return;
  }

  const gpu::Scene scene = build_scene(metrics);

  if (exit_code_ != 0) {
    window.request_close();

    return;
  }

  auto drawn = renderer_->render(scene, last && options_.wants_capture());

  if (!drawn) {
    fail(window, drawn.error());

    return;
  }

  ++frames_drawn_;

  if (drawn->has_value()) {
    if (auto done = finish(**drawn, metrics); !done) {
      fail(window, done.error());

      return;
    }
  }

  if (options_.frames == 0) return;

  // A run limited to N frames keeps asking for the next one, since the loop draws on demand.
  if (last) {
    window.request_close();
  } else {
    window.invalidate();
  }
}

}  // namespace scx::hello
