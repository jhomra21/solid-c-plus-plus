#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <string>

#include "options.h"
#include "record.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/js_app/js_app.h"
#include "scx/text/font_engine.h"
#include "transport.h"

namespace scx::stress_daw {

/** The size a frame is laid out and drawn at. */
struct FrameGeometry {
  float width = kWindowWidth;
  float height = kWindowHeight;
  float scale = 1;
};

struct FrameResult {
  FrameRecord record;
  /** Set when the frame was captured. */
  std::optional<gpu::Image> image;
};

/** The font and the JS app of a scene. They need no GPU, so they load while the GPU starts. */
struct SceneParts {
  text::FontEngine font;
  std::unique_ptr<js_app::JsApp> app;
};

/** The farthest each moving thing went, to show it never left its content. */
struct Observed {
  double playhead = 0;
  double scroll_x = 0;
  double scroll_y = 0;
  double lowest = 0;
};

/**
 * The stress scene with its JS app, its font and its renderer, and one frame of it: write the
 * transport (and in the live-slot variant the meters) into slots, call JS (signal variant only),
 * then layout, paint, upload and render. A window and a headless run both call frame(), so what
 * they measure and draw is the same.
 *
 * Use it from one thread (D-23).
 */
class Stress {
 public:
  /** Loads the font and the bundle. Call it while the GPU worker runs (D-42). */
  static std::expected<SceneParts, std::string> load_scene(const Options& options);
  /** The scene from its parts and a renderer. */
  static std::unique_ptr<Stress> create(const Options& options,
                                        std::unique_ptr<gpu::Renderer> renderer, SceneParts parts);

  Stress(const Stress&) = delete;
  Stress& operator=(const Stress&) = delete;
  Stress(Stress&&) = delete;
  Stress& operator=(Stress&&) = delete;
  ~Stress();

  /** Runs the next frame. The first call lays the scene out and reads the scroll extents. */
  std::expected<FrameResult, std::string> frame(const FrameGeometry& geometry, bool capture);

  /** The frame (by index) whose tick calls scxApp.stall() after the meters were written. */
  void stall_at(std::uint64_t index) { stall_frame_ = index; }

  std::uint64_t frames_drawn() const { return frames_; }
  tree::Document& document() { return app_->document(); }
  js_app::JsApp& app() { return *app_; }
  text::FontEngine& font() { return font_; }
  const text::FontEngine& font() const { return font_; }
  gpu::Renderer& renderer() { return *renderer_; }
  const gpu::Renderer& renderer() const { return *renderer_; }
  const tree::Document& document() const { return app_->document(); }
  const Observed& observed() const { return observed_; }
  const Extents& extents() const { return transport_->extents(); }
  /** JS errors so far, plus decoder rejections. */
  std::size_t error_count() const { return app_->error_count(); }

 private:
  Stress(const Options& options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font,
         std::unique_ptr<js_app::JsApp> app);

  std::expected<void, std::string> prepare(const FrameGeometry& geometry);
  void tick();
  void write_transport();

  Options options_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  std::unique_ptr<js_app::JsApp> app_;
  headless::FrameRenderer frames_renderer_;
  MeterModel model_;
  std::unique_ptr<Transport> transport_;
  Observed observed_;
  std::optional<std::uint64_t> stall_frame_;
  std::uint64_t frames_ = 0;
  FrameGeometry geometry_;
};

}  // namespace scx::stress_daw
