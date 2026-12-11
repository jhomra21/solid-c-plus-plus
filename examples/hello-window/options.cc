#include "options.h"

#include <charconv>
#include <string_view>

namespace scx::hello {

namespace {

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto result = std::from_chars(text.data(), text.data() + text.size(), value);

  if (result.ec != std::errc() || result.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

std::optional<Probe> parse_probe(std::string_view text) {
  const std::size_t comma = text.find(',');

  if (comma == std::string_view::npos) return std::nullopt;
  const auto x = parse_number<float>(text.substr(0, comma));
  const auto y = parse_number<float>(text.substr(comma + 1));

  if (!x || !y) return std::nullopt;

  return Probe{.x = *x, .y = *y};
}

std::expected<std::vector<Probe>, std::string> parse_probes(std::string_view text) {
  std::vector<Probe> probes;

  while (!text.empty()) {
    const std::size_t end = text.find(';');
    const auto probe = parse_probe(text.substr(0, end));

    if (!probe) return std::unexpected("--probe expects x,y[;x,y...]");
    probes.push_back(*probe);
    text = end == std::string_view::npos ? std::string_view() : text.substr(end + 1);
  }

  return probes;
}

std::expected<void, std::string> apply(Options& options, std::string_view flag,
                                       std::string_view value) {
  if (flag == "--frames") {
    const auto frames = parse_number<std::uint32_t>(value);

    if (!frames || *frames == 0) return std::unexpected("--frames expects a positive integer");
    options.frames = *frames;
  } else if (flag == "--screenshot") {
    options.screenshot = std::filesystem::path(value);
  } else if (flag == "--font") {
    options.font = std::filesystem::path(value);
  } else if (flag == "--probe") {
    auto probes = parse_probes(value);

    if (!probes) return std::unexpected(probes.error());
    options.probes.insert(options.probes.end(), probes->begin(), probes->end());
  } else {
    return std::unexpected("unknown flag " + std::string(flag));
  }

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

  if (options.wants_capture() && options.frames == 0) {
    return std::unexpected("--screenshot and --probe need --frames N, to know which frame is last");
  }

  return options;
}

}  // namespace scx::hello
