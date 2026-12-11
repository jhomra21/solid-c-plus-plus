#include "options.h"

#include <charconv>
#include <string_view>

namespace scx::hello_tree {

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
  if (flag == "--snap") {
    options.snap = std::filesystem::path(value);
  } else if (flag == "--tree") {
    options.tree = std::filesystem::path(value);
  } else if (flag == "--font") {
    options.font = std::filesystem::path(value);
  } else {
    return false;
  }

  return true;
}

std::expected<void, std::string> apply_frames(Options& options, std::string_view flag,
                                              std::string_view value) {
  if (flag == "--op-words") {
    const auto words = parse_number<std::size_t>(value);

    if (!words || *words < 64) return std::unexpected("--op-words expects a number of at least 64");
    options.op_words = *words;

    return {};
  }

  const auto frames = parse_number<std::uint32_t>(value);

  if (!frames || *frames == 0) return std::unexpected("--frames expects a positive integer");
  options.frames = *frames;

  return {};
}

std::expected<void, std::string> apply(Options& options, std::string_view flag,
                                       std::string_view value) {
  if (apply_path(options, flag, value)) return {};

  if (flag == "--op-words" || flag == "--frames") return apply_frames(options, flag, value);

  if (flag == "--size") {
    if (!parse_size(value, options)) return std::unexpected("--size expects WxH, such as 640x400");

    return {};
  }

  if (flag != "--scale") return std::unexpected("unknown flag " + std::string(flag));
  const auto scale = parse_number<float>(value);

  if (!scale || *scale <= 0) return std::unexpected("--scale expects a positive number");
  options.scale = *scale;

  return {};
}

}  // namespace

std::expected<Options, std::string> parse_options(std::span<const char* const> args) {
  Options options;

  options.font = SCX_DEFAULT_FONT_PATH;

  for (auto flag = args.begin(); flag != args.end(); flag += 2) {
    const auto value = std::next(flag);

    if (value == args.end()) return std::unexpected("missing a value after " + std::string(*flag));

    if (auto done = apply(options, *flag, *value); !done) return std::unexpected(done.error());
  }

  return options;
}

}  // namespace scx::hello_tree
