#pragma once

#include <memory>
#include <optional>
#include <string>

#include "options.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/platform/run_loop.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"

namespace scx::rune_hello {

/** Loads the one face the scene uses: Inter SemiBold, weight 600, in a small glyph atlas. */
std::expected<text::FontEngine, std::string> load_font(const Options& options);

/** Renders the scene offscreen and writes whatever --snap and --tree asked for. */
int run_headless(const Options& options);

/** The windowed mode: the same document and frame renderer, drawn on demand to a window. */
class RuneHelloApp final : public platform::FrameHandler {
 public:
  RuneHelloApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font);

  /** Builds the tree and wires its changes to the window. False, with the reason, on failure. */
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
  tree::Document document_;
  headless::FrameRenderer frames_;
  std::optional<Clock::time_point> toggle_at_;
  std::optional<Clock::time_point> exit_at_;
  bool on_;
  std::uint32_t frames_drawn_ = 0;
  std::uint32_t resizes_ = 0;
  std::uint32_t exposes_ = 0;
  int exit_code_ = 0;
};

}  // namespace scx::rune_hello
