#pragma once

#include <expected>
#include <string>

#include "driver.h"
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
  std::uint32_t atlas_side = 512;
  std::optional<std::filesystem::path> bold_font;
};

/** The app's driver, and the C++ app it drives when there is one (it must outlive the driver). */
struct MadeDriver {
  std::unique_ptr<AppInstance> app;
  std::unique_ptr<Driver> driver;
};

/** A driver for the app: its own for a JS app, else the view and reconciler runtime. */
std::expected<MadeDriver, std::string> make_driver(const AppConfig& config,
                                                   const DriverContext& context);

/** The op buffer and string area sizes of a run: --op-words, else the app's, else the defaults. */
struct DocumentSizes {
  std::size_t op_words = 0;
  std::size_t string_bytes = 0;
};

DocumentSizes document_sizes(const AppConfig& config, const Flags& flags);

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
