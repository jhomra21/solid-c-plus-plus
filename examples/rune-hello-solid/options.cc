#include "options.h"

#include <algorithm>
#include <charconv>
#include <string_view>

namespace scx::rune_hello_solid {

namespace {

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto result = std::from_chars(text.data(), text.data() + text.size(), value);

  if (result.ec != std::errc() || result.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

std::optional<LogicalSize> parse_size(std::string_view text) {
  const std::size_t cross = text.find('x');

  if (cross == std::string_view::npos) return std::nullopt;
  const auto width = parse_number<float>(text.substr(0, cross));
  const auto height = parse_number<float>(text.substr(cross + 1));

  if (!width || !height || *width < 1 || *height < 1) return std::nullopt;

  return LogicalSize{.width = *width, .height = *height};
}

std::expected<void, std::string> apply_path(Options& options, std::string_view flag,
                                            std::string_view value) {
  if (flag == "--snap") {
    options.snap = std::filesystem::path(value);
  } else if (flag == "--window-snap") {
    options.window_snap = std::filesystem::path(value);
  } else if (flag == "--tree") {
    options.tree = std::filesystem::path(value);
  } else if (flag == "--after-snap") {
    options.after_snap = std::filesystem::path(value);
  } else if (flag == "--after-tree") {
    options.after_tree = std::filesystem::path(value);
  } else if (flag == "--bundle") {
    options.bundle = std::filesystem::path(value);
  } else if (flag == "--font-dir") {
    options.font_dir = std::filesystem::path(value);
  } else {
    options.title = std::string(value);
  }

  return {};
}

std::expected<void, std::string> apply_count(Options& options, std::string_view flag,
                                             std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(std::string(flag) + " expects a positive integer");
  }

  if (flag == "--frames") {
    options.frames = *count;
  } else if (flag == "--exit-after-ms") {
    options.exit_after_ms = *count;
  } else if (flag == "--bench-updates") {
    options.bench_updates = *count;
  } else {
    options.toggle_after_ms = *count;
  }

  return {};
}

std::expected<void, std::string> apply_scene(Options& options, std::string_view value) {
  if (value != "off" && value != "on") return std::unexpected("--scene expects off or on");
  options.on = value == "on";

  return {};
}

std::expected<void, std::string> apply_geometry(Options& options, std::string_view flag,
                                                std::string_view value) {
  if (flag == "--size") {
    options.size = parse_size(value);

    if (!options.size) return std::unexpected("--size expects WxH, such as 320x200");

    return {};
  }

  const auto scale = parse_number<float>(value);

  if (!scale || *scale <= 0) return std::unexpected("--scale expects a positive number");
  options.scale = *scale;

  return {};
}

bool is_one_of(std::string_view flag, std::initializer_list<std::string_view> names) {
  return std::ranges::any_of(names, [flag](std::string_view name) { return flag == name; });
}

std::expected<void, std::string> apply(Options& options, std::string_view flag,
                                       std::string_view value) {
  if (flag == "--scene") return apply_scene(options, value);

  if (flag == "--show") {
    if (value != "early" && value != "late") return std::unexpected("--show expects early or late");
    options.show_early = value == "early";

    return {};
  }

  if (is_one_of(flag, {
                          "--snap",
                          "--window-snap",
                          "--tree",
                          "--font-dir",
                          "--title",
                          "--after-snap",
                          "--after-tree",
                          "--bundle",
                      })) {
    return apply_path(options, flag, value);
  }

  if (is_one_of(flag, {"--frames", "--exit-after-ms", "--toggle-after-ms", "--bench-updates"})) {
    return apply_count(options, flag, value);
  }

  if (is_one_of(flag, {"--size", "--scale"})) return apply_geometry(options, flag, value);

  return std::unexpected("unknown flag " + std::string(flag));
}

}  // namespace

std::expected<Options, std::string> parse_options(std::span<const char* const> args) {
  Options options;

  options.font_dir = SCX_FONT_DIR;
  options.bundle = SCX_DEFAULT_BUNDLE_PATH;

  for (auto flag = args.begin(); flag != args.end();) {
    if (std::string_view(*flag) == "--log-frames") {
      options.log_frames = true;
      ++flag;

      continue;
    }

    const auto value = std::next(flag);

    if (value == args.end()) return std::unexpected("missing a value after " + std::string(*flag));

    if (auto done = apply(options, *flag, *value); !done) return std::unexpected(done.error());
    flag += 2;
  }

  return options;
}

}  // namespace scx::rune_hello_solid
