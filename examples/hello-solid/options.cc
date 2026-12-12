#include "options.h"

#include <charconv>
#include <string_view>

namespace scx::hello_solid {

namespace {

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto result = std::from_chars(text.data(), text.data() + text.size(), value);

  if (result.ec != std::errc() || result.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

bool parse_size(std::string_view text, Options& options) {
  const std::size_t cross = text.find('x');

  if (cross == std::string_view::npos) return false;
  const auto width = parse_number<float>(text.substr(0, cross));
  const auto height = parse_number<float>(text.substr(cross + 1));

  if (!width || !height || *width < 1 || *height < 1) return false;
  options.width = *width;
  options.height = *height;

  return true;
}

/** True when the flag names a file. */
bool apply_path(Options& options, std::string_view flag, std::string_view value) {
  const std::filesystem::path path(value);

  if (flag == "--snap") {
    options.snap = path;
  } else if (flag == "--tree") {
    options.tree = path;
  } else if (flag == "--after-snap") {
    options.after_snap = path;
  } else if (flag == "--after-tree") {
    options.after_tree = path;
  } else if (flag == "--font") {
    options.font = path;
  } else if (flag == "--bold-font") {
    options.bold_font = path;
  } else if (flag == "--bundle") {
    options.bundle = path;
  } else {
    return false;
  }

  return true;
}

std::expected<void, std::string> apply_count(Options& options, std::string_view flag,
                                             std::string_view value) {
  if (flag == "--op-words") {
    const auto words = parse_number<std::size_t>(value);

    if (!words || *words < 64) return std::unexpected("--op-words expects a number of at least 64");
    options.op_words = *words;

    return {};
  }

  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(std::string(flag) + " expects a positive integer");
  }

  if (flag == "--frames") {
    options.frames = *count;
  } else if (flag == "--atlas-side") {
    options.atlas_side = *count;
  } else if (flag == "--bench-updates") {
    options.bench_updates = *count;
  } else {
    options.update_after_frames = *count;
  }

  return {};
}

std::expected<void, std::string> apply_geometry(Options& options, std::string_view flag,
                                                std::string_view value) {
  if (flag == "--size") {
    if (!parse_size(value, options)) return std::unexpected("--size expects WxH, such as 640x400");

    return {};
  }

  const auto scale = parse_number<float>(value);

  if (!scale || *scale <= 0) return std::unexpected("--scale expects a positive number");
  options.scale = *scale;

  return {};
}

std::expected<void, std::string> apply_cull(Options& options, std::string_view value) {
  if (value != "on" && value != "off") return std::unexpected("--cull expects on or off");
  options.cull = value == "on";

  return {};
}

std::expected<void, std::string> apply(Options& options, std::string_view flag,
                                       std::string_view value) {
  if (apply_path(options, flag, value)) return {};

  if (flag == "--cull") return apply_cull(options, value);

  if (flag == "--op-words" || flag == "--frames" || flag == "--update-after-frames" ||
      flag == "--bench-updates" || flag == "--atlas-side") {
    return apply_count(options, flag, value);
  }

  if (flag == "--size" || flag == "--scale") return apply_geometry(options, flag, value);

  return std::unexpected("unknown flag " + std::string(flag));
}

}  // namespace

std::expected<Options, std::string> parse_options(std::span<const char* const> args) {
  Options options;

  options.font = SCX_DEFAULT_FONT_PATH;
  options.bundle = SCX_DEFAULT_BUNDLE_PATH;

  for (auto flag = args.begin(); flag != args.end(); flag += 2) {
    const auto value = std::next(flag);

    if (value == args.end()) return std::unexpected("missing a value after " + std::string(*flag));

    if (auto done = apply(options, *flag, *value); !done) return std::unexpected(done.error());
  }

  return options;
}

}  // namespace scx::hello_solid
