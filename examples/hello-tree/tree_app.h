#pragma once

#include <memory>
#include <string>

#include "options.h"
#include "scx/gpu/renderer.h"
#include "scx/headless/frame_renderer.h"
#include "scx/platform/run_loop.h"
#include "scx/text/font_engine.h"
#include "scx/tree/document.h"

namespace scx::hello_tree {

/** Builds the scene into a document. False, with the reason, when the decoder refused it. */
bool build_document(tree::Document& document, std::string& error);

/** Renders the scene offscreen and writes whatever --snap and --tree asked for. */
int run_headless(const Options& options);

/** The windowed mode: the same document and frame renderer, drawn to a window. */
class TreeApp final : public platform::FrameHandler {
 public:
  TreeApp(Options options, std::unique_ptr<gpu::Renderer> renderer, text::FontEngine font);

  bool ready(platform::Window& window, std::string& error);

  void on_event(platform::Window& window, const platform::Event& event) override;
  void on_frame(platform::Window& window) override;

  int exit_code() const;

 private:
  Options options_;
  std::unique_ptr<gpu::Renderer> renderer_;
  text::FontEngine font_;
  tree::Document document_;
  headless::FrameRenderer frames_;
  std::uint32_t frames_drawn_ = 0;
  int exit_code_ = 0;
};

}  // namespace scx::hello_tree
