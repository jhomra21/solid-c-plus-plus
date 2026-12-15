#include "options.h"

#include <algorithm>
#include <charconv>
#include <functional>
#include <string_view>
#include <vector>

namespace scx::stress_daw {

namespace {

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto result = std::from_chars(text.data(), text.data() + text.size(), value);

  if (result.ec != std::errc() || result.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

using Done = std::expected<void, std::string>;

Done set_count(std::uint32_t& target, std::string_view flag, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0)
    return std::unexpected(std::string(flag) + " expects a positive integer");
  target = *count;

  return {};
}

Done set_positive(double& target, std::string_view flag, std::string_view value) {
  const auto number = parse_number<double>(value);

  if (!number || *number <= 0)
    return std::unexpected(std::string(flag) + " expects a positive number");
  target = *number;

  return {};
}

Done set_meters(Options& options, std::string_view value) {
  if (value != "signals" && value != "live")
    return std::unexpected("--meters expects signals or live");
  options.live = value == "live";

  return {};
}

Done set_scale(Options& options, std::string_view value) {
  double scale = 0;

  if (auto done = set_positive(scale, "--scale", value); !done) return done;
  options.scale = static_cast<float>(scale);

  return {};
}

Done set_rescale_after(Options& options, std::string_view value) {
  const auto frame = parse_number<std::uint32_t>(value);

  if (!frame) return std::unexpected("--rescale-after expects a frame number");
  options.rescale_after = frame;

  return {};
}

Done set_rescale_to(Options& options, std::string_view value) {
  double scale = 0;

  if (auto done = set_positive(scale, "--rescale-to", value); !done) return done;
  options.rescale_to = static_cast<float>(scale);

  return {};
}

Done set_bench_clock(Options& options, std::string_view value) {
  if (value != "warm" && value != "quiet") {
    return std::unexpected("--bench-clock expects warm or quiet, not \"" + std::string(value) +
                           "\"");
  }

  options.warm_clock = value == "warm";
  options.bench_clock_given = true;

  return {};
}

Done set_flag(bool& target, bool value) {
  target = value;

  return {};
}

/** One flag: its name, whether it takes a value, and what it does to the options. */
struct Flag {
  std::string_view name;
  bool takes_value = false;
  std::function<Done(Options&, std::string_view)> apply;
};

Flag count_flag(std::string_view name, std::uint32_t Options::* member) {
  return {
      .name = name,
      .takes_value = true,
      .apply = [name, member](
                   Options& options,
                   std::string_view value) { return set_count(options.*member, name, value); },
  };
}

Flag switch_flag(std::string_view name, bool Options::* member, bool state) {
  return {
      .name = name,
      .takes_value = false,
      .apply = [member, state](Options& options,
                               std::string_view) { return set_flag(options.*member, state); },
  };
}

template <typename Path>
Flag path_flag(std::string_view name, Path Options::* member) {
  return {
      .name = name,
      .takes_value = true,
      .apply =
          [member](Options& options, std::string_view value) {
            options.*member = std::filesystem::path(value);

            return Done();
          },
  };
}

Done set_at_frame(Options& options, std::string_view value) {
  const auto frame = parse_number<std::uint32_t>(value);

  if (!frame) return std::unexpected("--at-frame expects a frame number");
  options.at_frame = *frame;

  return {};
}

Done set_speed(Options& options, std::string_view value) {
  return set_positive(options.speed, "--speed", value);
}

const std::vector<Flag>& flags() {
  static const std::vector<Flag> kFlags{
      {.name = "--meters", .takes_value = true, .apply = set_meters},
      {.name = "--scale", .takes_value = true, .apply = set_scale},
      {.name = "--speed", .takes_value = true, .apply = set_speed},
      {.name = "--bench-clock", .takes_value = true, .apply = set_bench_clock},
      {.name = "--at-frame", .takes_value = true, .apply = set_at_frame},
      {.name = "--rescale-after", .takes_value = true, .apply = set_rescale_after},
      {.name = "--rescale-to", .takes_value = true, .apply = set_rescale_to},
      switch_flag("--headless", &Options::headless, true),
      switch_flag("--no-labels", &Options::labels, false),
      switch_flag("--no-cull", &Options::cull, false),
      count_flag("--atlas-side", &Options::atlas_side),
      count_flag("--text-cache-bytes", &Options::text_cache_bytes),
      switch_flag("--bench", &Options::bench, true),
      switch_flag("--stall-test", &Options::stall_test, true),
      switch_flag("--no-batch-bench", &Options::batch_bench, false),
      switch_flag("--static", &Options::animate, false),
      count_flag("--seed", &Options::seed),
      count_flag("--bench-frames", &Options::bench_frames),
      count_flag("--warmup", &Options::warmup_frames),
      count_flag("--stall-ms", &Options::stall_ms),
      count_flag("--frames", &Options::frames),
      path_flag("--snap", &Options::snap),
      path_flag("--tree", &Options::tree),
      path_flag("--perf-out", &Options::perf_out),
      path_flag("--bundle", &Options::bundle),
      path_flag("--font-dir", &Options::font_dir),
  };

  return kFlags;
}
}  // namespace

std::expected<Options, std::string> parse_options(std::span<const char* const> args) {
  Options options;

  options.font_dir = SCX_FONT_DIR;
  options.bundle = SCX_DEFAULT_BUNDLE_PATH;

  for (auto at = args.begin(); at != args.end(); ++at) {
    const std::string_view name(*at);

    const auto known =
        std::ranges::find_if(flags(), [name](const Flag& flag) { return flag.name == name; });

    if (known == flags().end()) return std::unexpected("unknown flag " + std::string(name));
    std::string_view value;

    if (known->takes_value) {
      if (++at == args.end()) return std::unexpected("missing a value after " + std::string(name));
      value = *at;
    }

    if (auto done = known->apply(options, value); !done) return std::unexpected(done.error());
  }

  if (options.bench_clock_given && !options.bench) {
    return std::unexpected("--bench-clock needs --bench");
  }

  return options;
}

}  // namespace scx::stress_daw
