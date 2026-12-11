#pragma once

#include <memory>
#include <optional>
#include <string>

#include "options.h"
#include "scx/gpu/renderer.h"
#include "scx/platform/run_loop.h"
#include "scx/text/font_engine.h"

namespace scx::hello {

/** The window contents: a #16181d background, a blue rounded rectangle and one line of text. */
class HelloApp final : public platform::FrameHandler {
 public:
  HelloApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font);

  void on_event(platform::Window& window, const platform::Event& event) override;
  void on_frame(platform::Window& window) override;

  /** 0 after a clean run. Non-zero after a render, output or GPU validation error. */
  int exit_code() const;

 private:
  gpu::Scene build_scene(const platform::WindowMetrics& metrics);
  std::expected<void, std::string> sync_atlas();
  std::expected<void, std::string> finish(const gpu::Image& image,
                                          const platform::WindowMetrics& metrics) const;
  void fail(platform::Window& window, const std::string& message);

  Options options_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  std::optional<text::TextLayout> layout_;
  float layout_scale_ = 0;
  std::uint64_t atlas_version_ = 0;
  std::uint32_t frames_drawn_ = 0;
  int exit_code_ = 0;
};

}  // namespace scx::hello
