#pragma once

#include <memory>
#include <string>

#include "options.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/js_app/js_app.h"
#include "scx/platform/run_loop.h"
#include "scx/text/font_engine.h"

namespace scx::hello_solid {

inline constexpr Color kBackground = rgb(0x16181d);

/** The font these options name: one face, or two when --bold-font is given. */
std::expected<text::FontEngine, std::string> load_font(const Options& options);

/** The JS app for these options, with the font's layout wired to its reads. */
std::expected<std::unique_ptr<js_app::JsApp>, std::string> make_app(const Options& options);

/** Renders the Solid scene offscreen and writes whatever --snap, --tree and --after-* asked for. */
int run_headless(const Options& options);

/** The windowed mode: the same document and frame renderer, drawn on demand to a window. */
class SolidApp final : public platform::FrameHandler {
 public:
  /** Takes the JS app already loaded, so its load overlaps the GPU's start (D-42). */
  SolidApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font,
           std::unique_ptr<js_app::JsApp> app);

  /** Wires the app's changes to the window. Call it once the window exists. */
  void ready(platform::Window& window);

  void on_event(platform::Window& window, const platform::Event& event) override;
  void on_frame(platform::Window& window) override;

  int exit_code() const;

 private:
  Options options_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  std::unique_ptr<js_app::JsApp> app_;
  std::unique_ptr<headless::FrameRenderer> frames_;
  std::uint32_t frames_drawn_ = 0;
  bool in_frame_ = false;
  int exit_code_ = 0;
};

}  // namespace scx::hello_solid
