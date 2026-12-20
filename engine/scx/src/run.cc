#include <exception>
#include <iostream>
#include <span>
#include <utility>
#include <vector>

#include "app_runtime.h"
#include "runner.h"
#include "scx/core/planted.h"
#include "scx/core/startup_trace.h"

namespace scx::detail {

namespace {

std::filesystem::path default_font_dir() { return SCX_FONT_DIR; }

RunPlan make_plan(const AppConfig& config, const Flags& flags) {
  const LogicalSize window = config.window_size.value_or(config.snap_size);
  const LogicalSize fallback = flags.headless() ? config.snap_size : window;

  return {
      .scene = flags.scene.value_or(config.scenes.empty() ? std::string() : config.scenes.front()),
      .size = flags.size.value_or(fallback),
      .scale = flags.scale.value_or(1),
      .font_dir = flags.font_dir.value_or(default_font_dir()),
      .atlas_side = flags.atlas_side.value_or(config.atlas_side),
      .bold_font = flags.bold_font,
  };
}

std::expected<void, std::string> probe_outputs(const Flags& flags) {
  const std::pair<std::string_view, const std::optional<std::filesystem::path>*> outputs[] = {
      {"--snap", &flags.snap},
      {"--tree", &flags.tree},
      {"--window-snap", &flags.window_snap},
      {"--trace", &flags.trace},
      {"--perf-out", &flags.perf_out},
  };

  for (const auto& [name, path] : outputs) {
    if (!path->has_value()) continue;

    if (auto probed = probe_writable(**path); !probed) {
      return std::unexpected(
          one_line(std::string(name) + " " + (*path)->string() + ": " + probed.error()));
    }
  }

  return {};
}

int print_scenes(const AppConfig& config) {
  for (const std::string& name : config.scenes) std::cout << name << '\n';

  return 0;
}

/** The flags, and the check that SCX_PLANT_BUG names a plant this build has. */
std::expected<Flags, std::string> parse_run_flags(std::span<const char* const> args) {
  auto flags = parse_flags(args);

  if (!flags) return flags;

  if (auto planted = planted::check_environment(); !planted) {
    return std::unexpected(planted.error());
  }

  return flags;
}

int run_checked(const AppConfig& config, std::span<const char* const> args) {
  auto flags = parse_run_flags(args);

  if (!flags) return fail(config, flags.error(), kExitUsage);

  const RunPlan plan = make_plan(config, *flags);

  if (auto valid = validate_flags(*flags, config, plan.size); !valid) {
    return fail(config, valid.error(), kExitUsage);
  }

  if (flags->list_scenes) return print_scenes(config);

  if (auto probed = probe_outputs(*flags); !probed) return fail(config, probed.error(), kExitUsage);

  if (!config.error.empty()) return fail(config, config.error, kExitFailed);

  if (!config.make_app && !config.make_driver) {
    return fail(config, "the app has no view", kExitFailed);
  }

  if (config.fonts.empty()) return fail(config, "the app has no font", kExitFailed);

  return flags->headless() ? run_headless(config, *flags, plan)
                           : run_windowed(config, *flags, plan);
}

}  // namespace

int fail(const AppConfig& config, const std::string& message, int code) {
  std::cerr << config.name << ": " << message << '\n';

  return code;
}

std::expected<text::FontEngine, std::string> load_fonts(const AppConfig& config,
                                                        const RunPlan& plan) {
  std::vector<text::FontFile> files;

  files.reserve(config.fonts.size());

  for (const FontEntry& font : config.fonts) {
    files.push_back({.path = plan.font_dir / font.file, .weight = font.weight});
  }

  if (plan.bold_font) files.push_back({.path = *plan.bold_font, .weight = 600});

  return text::FontEngine::load_family(files, plan.atlas_side);
}

std::expected<MadeDriver, std::string> make_driver(const AppConfig& config,
                                                   const DriverContext& context) {
  if (config.make_driver) {
    auto driver = config.make_driver(context);

    if (!driver) return std::unexpected(std::move(driver.error()));

    return MadeDriver{.driver = std::move(*driver)};
  }

  MadeDriver made{.app = config.make_app(context.scene)};

  made.driver = std::make_unique<Runtime>(context.document, made.app.get(), context.clock,
                                          context.virtual_clock, context.trace);

  return made;
}

DocumentSizes document_sizes(const AppConfig& config, const Flags& flags) {
  std::size_t words = tree::kDefaultOpWords;

  if (flags.op_words != 0) {
    words = flags.op_words;
  } else if (config.op_words != 0) {
    words = config.op_words;
  }

  return {
      .op_words = words,
      .string_bytes = config.string_bytes != 0 ? config.string_bytes : tree::kDefaultStringBytes,
  };
}

int run_config(const AppConfig& config, int argc, char** argv) {
  startup::mark("main");

  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> args(argv + 1, static_cast<std::size_t>(argc - 1));

    return run_checked(config, args);
  } catch (const std::exception& error) {
    return fail(config, one_line(error.what()), kExitFailed);
  }
}

}  // namespace scx::detail
