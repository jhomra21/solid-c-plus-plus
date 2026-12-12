#pragma once

#include <memory>
#include <optional>
#include <string>

#include "options.h"
#include "scx/core/color.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/js_app/js_app.h"
#include "scx/platform/run_loop.h"
#include "scx/text/font_engine.h"

namespace scx::rune_hello_solid {

/** The page background: the same color as the C++ twin (examples/rune-hello/scene.h). */
inline constexpr Color kBackground = unpack_rgba8(0x121314ff);

/** Loads the one face the scene uses: Inter SemiBold, weight 600, in a small glyph atlas. */
std::expected<text::FontEngine, std::string> load_font(const Options& options);

/** The JS app for these options. It is not loaded yet, so a caller can overlap that with other
 * work. */
std::expected<std::unique_ptr<js_app::JsApp>, std::string> make_app(const Options& options);

/** Renders the Solid scene offscreen and writes whatever --snap, --tree and --after-* asked for. */
int run_headless(const Options& options);

/** The windowed mode: the same document and frame renderer, drawn on demand to a window. */
class RuneHelloSolidApp final : public platform::FrameHandler {
 public:
  RuneHelloSolidApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font,
                    std::unique_ptr<js_app::JsApp> app);

  /** Wires the app's changes to the window. False, with the reason, when the app is not usable. */
  bool ready(platform::Window& window, std::string& error);

  void on_event(platform::Window& window, const platform::Event& event) override;
  void on_frame(platform::Window& window) override;
  std::optional<Clock::time_point> deadline() const override;
  void on_deadline(platform::Window& window) override;

  int exit_code() const;

 private:
  void log_frame(const platform::WindowMetrics& metrics) const;
  void print_stats() const;

  Options options_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  std::unique_ptr<js_app::JsApp> app_;
  headless::FrameRenderer frames_;
  std::optional<Clock::time_point> toggle_at_;
  std::optional<Clock::time_point> exit_at_;
  bool on_;
  bool in_frame_ = false;
  std::uint32_t frames_drawn_ = 0;
  std::uint32_t resizes_ = 0;
  std::uint32_t exposes_ = 0;
  int exit_code_ = 0;
};

}  // namespace scx::rune_hello_solid
