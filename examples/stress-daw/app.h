#pragma once

#include <memory>
#include <optional>
#include <string>

#include "options.h"
#include "run.h"
#include "scx/platform/run_loop.h"
#include "stress.h"

namespace scx::stress_daw {

/** The background color of the page (app/main.tsx draws the same on top). */
inline constexpr std::uint32_t kPageRgba = 0x0b0c0eff;

/** Offscreen run: draws the planned frames, writes --snap and --tree, then perf.json if measuring.
 */
int run_headless(const Options& options);

/**
 * Windowed run. It asks for a frame from every frame it draws (the scene animates, so D-40's
 * on-demand loop must be kept busy), draws the planned frames, writes perf.json and closes.
 */
class StressApp final : public platform::FrameHandler {
 public:
  StressApp(Options options, std::unique_ptr<Stress> stress);

  void on_event(platform::Window& window, const platform::Event& event) override;
  void on_frame(platform::Window& window) override;

  int exit_code() const;

 private:
  void finish(platform::Window& window);

  Options options_;
  std::unique_ptr<Stress> stress_;
  Run run_;
  bool in_frame_ = false;
  bool first_frame_reported_ = false;
  int exit_code_ = 0;
};

/** Creates the window, the renderer and the scene and runs them. */
int run_windowed(const Options& options);

}  // namespace scx::stress_daw
