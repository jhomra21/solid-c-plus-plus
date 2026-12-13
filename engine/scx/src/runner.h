#pragma once

#include <expected>
#include <string>

#include "flags.h"
#include "scx/scx.h"
#include "scx/text/font_engine.h"

namespace scx::detail {

/** Process exit codes (engine/scx/README.md). */
inline constexpr int kExitFailed = 1;
inline constexpr int kExitUsage = 2;

/** What a run needs once the flags are checked. */
struct RunPlan {
  std::string scene;
  LogicalSize size;
  float scale = 1;
  std::filesystem::path font_dir;
};

/** Prints "<app>: <message>" to stderr and returns `code`. */
int fail(const AppConfig& config, const std::string& message, int code);

/** Loads the app's fonts from the plan's font directory into a glyph atlas. */
std::expected<text::FontEngine, std::string> load_fonts(const AppConfig& config,
                                                        const RunPlan& plan);

/** --snap, --tree: no window. */
int run_headless(const AppConfig& config, const Flags& flags, const RunPlan& plan);

/** The window and its frame loop. */
int run_windowed(const AppConfig& config, const Flags& flags, const RunPlan& plan);

}  // namespace scx::detail
