#include "flags.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <format>
#include <fstream>
#include <iterator>
#include <system_error>

namespace scx::detail {

namespace {

using Applied = std::expected<void, std::string>;

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto result = std::from_chars(text.data(), text.data() + text.size(), value);

  if (result.ec != std::errc() || result.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

Applied set_snap(Flags& flags, std::string_view value) {
  flags.snap = std::filesystem::path(value);

  return {};
}

Applied set_tree(Flags& flags, std::string_view value) {
  flags.tree = std::filesystem::path(value);

  return {};
}

Applied set_window_snap(Flags& flags, std::string_view value) {
  flags.window_snap = std::filesystem::path(value);

  return {};
}

Applied set_script(Flags& flags, std::string_view value) {
  flags.script = std::filesystem::path(value);

  return {};
}

Applied set_trace(Flags& flags, std::string_view value) {
  flags.trace = std::filesystem::path(value);

  return {};
}

Applied set_at(Flags& flags, std::string_view value) {
  const auto time = parse_number<std::int64_t>(value);

  if (!time || *time < 0 || *time > kMaxAtMs) {
    return std::unexpected(std::format(
        "--at expects a whole number of milliseconds from 0 to {}, not \"{}\"", kMaxAtMs, value));
  }

  flags.at = time;

  return {};
}

Applied set_font_dir(Flags& flags, std::string_view value) {
  flags.font_dir = std::filesystem::path(value);

  return {};
}

Applied set_scene(Flags& flags, std::string_view value) {
  flags.scene = std::string(value);

  return {};
}

Applied set_title(Flags& flags, std::string_view value) {
  flags.title = std::string(value);

  return {};
}

Applied set_size(Flags& flags, std::string_view value) {
  const std::size_t cross = value.find('x');

  const auto width = cross == std::string_view::npos
                         ? std::nullopt
                         : parse_number<std::uint32_t>(value.substr(0, cross));

  const auto height = cross == std::string_view::npos
                          ? std::nullopt
                          : parse_number<std::uint32_t>(value.substr(cross + 1));

  if (!width || !height || *width == 0 || *height == 0 || *width > kMaxDeviceSide ||
      *height > kMaxDeviceSide) {
    return std::unexpected(std::format(
        "--size expects WxH, two whole numbers from 1 to {}, not \"{}\"", kMaxDeviceSide, value));
  }

  flags.size =
      LogicalSize{.width = static_cast<float>(*width), .height = static_cast<float>(*height)};

  return {};
}

Applied set_scale(Flags& flags, std::string_view value) {
  const auto scale = parse_number<float>(value);

  if (!scale || !std::isfinite(*scale) || *scale <= 0 || *scale > kMaxScale) {
    return std::unexpected(std::format(
        "--scale expects a number above 0 and at most {}, not \"{}\"", kMaxScale, value));
  }

  flags.scale = scale;

  return {};
}

Applied set_hit(Flags& flags, std::string_view value) {
  const std::size_t comma = value.find(',');

  const auto x =
      comma == std::string_view::npos ? std::nullopt : parse_number<float>(value.substr(0, comma));

  const auto y =
      comma == std::string_view::npos ? std::nullopt : parse_number<float>(value.substr(comma + 1));

  if (!x || !y || !std::isfinite(*x) || !std::isfinite(*y)) {
    return std::unexpected(
        std::format("--hit expects x,y, two finite numbers in points, not \"{}\"", value));
  }

  flags.hit = Point{.x = *x, .y = *y};

  return {};
}

Applied set_frames(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("--frames expects a positive whole number, not \"{}\"", value));
  }

  flags.frames = *count;

  return {};
}

Applied set_op_words(Flags& flags, std::string_view value) {
  const auto words = parse_number<std::uint32_t>(value);

  if (!words || *words < kMinOpWords) {
    return std::unexpected(std::format(
        "--op-words expects a whole number of at least {}, not \"{}\"", kMinOpWords, value));
  }

  flags.op_words = *words;

  return {};
}

Applied set_bench(Flags& flags, std::string_view /*value*/) {
  flags.bench = true;

  return {};
}

Applied set_bench_frames(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("--bench-frames expects a positive whole number, not \"{}\"", value));
  }

  flags.bench_frames = *count;

  return {};
}

Applied set_bench_touch(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("--bench-touch expects a positive whole number, not \"{}\"", value));
  }

  flags.bench_touch = *count;

  return {};
}

Applied set_bench_move(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("--bench-move expects a positive whole number, not \"{}\"", value));
  }

  flags.bench_move = *count;

  return {};
}

Applied set_bench_cold(Flags& flags, std::string_view /*value*/) {
  flags.bench_cold = true;

  return {};
}

Applied set_bench_clock(Flags& flags, std::string_view value) {
  if (value != "warm" && value != "quiet") {
    return std::unexpected(std::format("--bench-clock expects warm or quiet, not \"{}\"", value));
  }

  flags.bench_clock_warm = value == "warm";
  flags.bench_clock_given = true;

  return {};
}

Applied set_warmup(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count) {
    return std::unexpected(
        std::format("--warmup expects a whole number of frames, not \"{}\"", value));
  }

  flags.warmup = *count;

  return {};
}

Applied set_perf_out(Flags& flags, std::string_view value) {
  flags.perf_out = std::filesystem::path(value);

  return {};
}

Applied set_exit_after(Flags& flags, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("--exit-after-ms expects a positive whole number, not \"{}\"", value));
  }

  flags.exit_after_ms = *count;

  return {};
}

Applied set_show(Flags& flags, std::string_view value) {
  if (value != "early" && value != "late") {
    return std::unexpected(std::format("--show expects early or late, not \"{}\"", value));
  }

  flags.show_early = value == "early";

  return {};
}

Applied set_log_frames(Flags& flags, std::string_view /*value*/) {
  flags.log_frames = true;

  return {};
}

Applied set_bundle(Flags& flags, std::string_view value) {
  flags.bundle = std::filesystem::path(value);

  return {};
}

Applied set_after_snap(Flags& flags, std::string_view value) {
  flags.after_snap = std::filesystem::path(value);

  return {};
}

Applied set_after_tree(Flags& flags, std::string_view value) {
  flags.after_tree = std::filesystem::path(value);

  return {};
}

Applied set_services(Flags& flags, std::string_view value) {
  flags.services = std::filesystem::path(value);

  return {};
}

Applied set_bold_font(Flags& flags, std::string_view value) {
  flags.bold_font = std::filesystem::path(value);

  return {};
}

Applied set_drive(Flags& flags, std::string_view /*value*/) {
  flags.drive = true;

  return {};
}

Applied set_dev(Flags& flags, std::string_view /*value*/) {
  flags.dev = true;

  return {};
}

Applied set_dev_parent(Flags& flags, std::string_view value) {
  const auto pid = parse_number<std::uint64_t>(value);

  if (!pid || *pid == 0) {
    return std::unexpected(std::format(
        "--dev-parent expects a process id, a positive whole number, not \"{}\"", value));
  }

  flags.dev_parent = pid;

  return {};
}

Applied set_dev_snaps(Flags& flags, std::string_view value) {
  flags.dev_snaps = std::filesystem::path(value);

  return {};
}

Applied set_positive(std::uint32_t& field, std::string_view name, std::string_view value) {
  const auto count = parse_number<std::uint32_t>(value);

  if (!count || *count == 0) {
    return std::unexpected(
        std::format("{} expects a positive whole number, not \"{}\"", name, value));
  }

  field = *count;

  return {};
}

Applied set_bench_updates(Flags& flags, std::string_view value) {
  return set_positive(flags.bench_updates, "--bench-updates", value);
}

Applied set_update_after_ms(Flags& flags, std::string_view value) {
  return set_positive(flags.update_after_ms, "--update-after-ms", value);
}

Applied set_update_after_frames(Flags& flags, std::string_view value) {
  return set_positive(flags.update_after_frames, "--update-after-frames", value);
}

Applied set_cull(Flags& flags, std::string_view value) {
  if (value != "on" && value != "off") {
    return std::unexpected(std::format("--cull expects on or off, not \"{}\"", value));
  }

  flags.cull = value == "on";

  return {};
}

Applied set_atlas_side(Flags& flags, std::string_view value) {
  const auto side = parse_number<std::uint32_t>(value);

  if (!side || *side < kMinAtlasSide || *side > kMaxDeviceSide) {
    return std::unexpected(
        std::format("--atlas-side expects a whole number from {} to {}, not \"{}\"", kMinAtlasSide,
                    kMaxDeviceSide, value));
  }

  flags.atlas_side = side;

  return {};
}

Applied set_list_scenes(Flags& flags, std::string_view /*value*/) {
  flags.list_scenes = true;

  return {};
}

struct FlagDef {
  std::string_view name;
  bool takes_value;
  bool windowed_only;
  Applied (*apply)(Flags&, std::string_view);
};

constexpr auto kFlagTable = std::to_array<FlagDef>({
    {.name = "--snap", .takes_value = true, .windowed_only = false, .apply = set_snap},
    {.name = "--tree", .takes_value = true, .windowed_only = false, .apply = set_tree},
    {.name = "--hit", .takes_value = true, .windowed_only = false, .apply = set_hit},
    {.name = "--script", .takes_value = true, .windowed_only = false, .apply = set_script},
    {.name = "--trace", .takes_value = true, .windowed_only = false, .apply = set_trace},
    {.name = "--at", .takes_value = true, .windowed_only = false, .apply = set_at},
    {.name = "--scene", .takes_value = true, .windowed_only = false, .apply = set_scene},
    {.name = "--size", .takes_value = true, .windowed_only = false, .apply = set_size},
    {.name = "--scale", .takes_value = true, .windowed_only = false, .apply = set_scale},
    {
        .name = "--list-scenes",
        .takes_value = false,
        .windowed_only = false,
        .apply = set_list_scenes,
    },
    {.name = "--font-dir", .takes_value = true, .windowed_only = false, .apply = set_font_dir},
    {.name = "--title", .takes_value = true, .windowed_only = true, .apply = set_title},
    {.name = "--frames", .takes_value = true, .windowed_only = true, .apply = set_frames},
    {
        .name = "--exit-after-ms",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_exit_after,
    },
    {.name = "--log-frames", .takes_value = false, .windowed_only = true, .apply = set_log_frames},
    {.name = "--window-snap", .takes_value = true, .windowed_only = true, .apply = set_window_snap},
    {.name = "--show", .takes_value = true, .windowed_only = true, .apply = set_show},
    {.name = "--op-words", .takes_value = true, .windowed_only = false, .apply = set_op_words},
    {.name = "--bench", .takes_value = false, .windowed_only = true, .apply = set_bench},
    {
        .name = "--bench-frames",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_bench_frames,
    },
    {
        .name = "--bench-touch",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_bench_touch,
    },
    {
        .name = "--bench-move",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_bench_move,
    },
    {.name = "--bench-cold", .takes_value = false, .windowed_only = true, .apply = set_bench_cold},
    {
        .name = "--bench-clock",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_bench_clock,
    },
    {.name = "--warmup", .takes_value = true, .windowed_only = true, .apply = set_warmup},
    {.name = "--perf-out", .takes_value = true, .windowed_only = true, .apply = set_perf_out},
    {.name = "--bundle", .takes_value = true, .windowed_only = false, .apply = set_bundle},
    {.name = "--after-snap", .takes_value = true, .windowed_only = false, .apply = set_after_snap},
    {.name = "--after-tree", .takes_value = true, .windowed_only = false, .apply = set_after_tree},
    {
        .name = "--bench-updates",
        .takes_value = true,
        .windowed_only = false,
        .apply = set_bench_updates,
    },
    {
        .name = "--update-after-ms",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_update_after_ms,
    },
    {
        .name = "--update-after-frames",
        .takes_value = true,
        .windowed_only = true,
        .apply = set_update_after_frames,
    },
    {.name = "--cull", .takes_value = true, .windowed_only = false, .apply = set_cull},
    {.name = "--atlas-side", .takes_value = true, .windowed_only = false, .apply = set_atlas_side},
    {.name = "--bold-font", .takes_value = true, .windowed_only = false, .apply = set_bold_font},
    {.name = "--services", .takes_value = true, .windowed_only = false, .apply = set_services},
    {.name = "--drive", .takes_value = false, .windowed_only = false, .apply = set_drive},
    {.name = "--dev", .takes_value = false, .windowed_only = false, .apply = set_dev},
    {.name = "--dev-parent", .takes_value = true, .windowed_only = true, .apply = set_dev_parent},
    {.name = "--dev-snaps", .takes_value = true, .windowed_only = true, .apply = set_dev_snaps},
});

const FlagDef* find_flag(std::string_view name) {
  for (const FlagDef& def : kFlagTable) {
    if (def.name == name) return &def;
  }

  return nullptr;
}

std::string known_scenes(const AppConfig& config) {
  if (config.scenes.empty()) return "this app has no scenes";
  std::string names;

  for (const std::string& name : config.scenes) names += (names.empty() ? "" : ", ") + name;

  return "the scenes are " + names;
}

std::string_view offscreen_flag(const Flags& flags) {
  if (flags.snap) return "--snap";

  if (flags.tree) return "--tree";

  if (flags.hit) return "--hit";

  if (flags.script) return "--script";

  if (flags.after_snap) return "--after-snap";

  if (flags.after_tree) return "--after-tree";

  if (flags.bench_updates != 0) return "--bench-updates";

  return flags.drive ? "--drive" : "--list-scenes";
}

/** --drive reads its steps from stdin, so it takes no script and no output of its own. */
Applied check_drive(const Flags& flags) {
  if (!flags.drive) return {};

  const std::pair<std::string_view, bool> others[] = {
      {"--script", flags.script.has_value()},
      {"--snap", flags.snap.has_value()},
      {"--tree", flags.tree.has_value()},
      {"--hit", flags.hit.has_value()},
      {"--after-snap", flags.after_snap.has_value()},
      {"--after-tree", flags.after_tree.has_value()},
      {"--bench-updates", flags.bench_updates != 0},
  };

  for (const auto& [name, given] : others) {
    if (given) return std::unexpected(std::format("--drive cannot be used with {}", name));
  }

  return {};
}

/** The bench's edit flags given: touch, move and cold. */
int edit_flags(const Flags& flags) {
  return static_cast<int>(flags.bench_touch != 0) + static_cast<int>(flags.bench_move != 0) +
         static_cast<int>(flags.bench_cold);
}

/** Whether a flag only --bench understands was given. */
bool bench_flags_given(const Flags& flags) {
  return flags.perf_out || flags.bench_frames != kDefaultBenchFrames ||
         flags.warmup != kDefaultWarmup || flags.bench_clock_given || edit_flags(flags) != 0;
}

/** The bench's own flags need --bench, and --bench owns the frame count and the exit. */
Applied check_bench(const Flags& flags) {
  if (bench_flags_given(flags) && !flags.bench) {
    return std::unexpected(
        "--bench-frames, --warmup, --perf-out, --bench-touch, --bench-move, --bench-cold and "
        "--bench-clock need --bench");
  }

  if (edit_flags(flags) > 1) {
    return std::unexpected("--bench-touch, --bench-move and --bench-cold are used one at a time");
  }

  if (flags.bench && (flags.frames != 0 || flags.exit_after_ms != 0 || flags.window_snap)) {
    return std::unexpected(
        "--bench cannot be used with --frames, --exit-after-ms or --window-snap: it counts its "
        "own frames and closes the window");
  }

  return {};
}

/** The JS flags need a JS app, and the update flags need an app that has an update function. */
Applied check_js_only(const Flags& flags, const AppConfig& config) {
  const std::pair<std::string_view, bool> js_only[] = {
      {"--bundle", flags.bundle.has_value()},
      {"--after-snap", flags.after_snap.has_value()},
      {"--after-tree", flags.after_tree.has_value()},
      {"--bench-updates", flags.bench_updates != 0},
      {"--update-after-ms", flags.update_after_ms != 0},
      {"--update-after-frames", flags.update_after_frames != 0},
      {"--services", flags.services.has_value()},
      {"--dev", flags.dev},
      {"--dev-parent", flags.dev_parent.has_value()},
      {"--dev-snaps", flags.dev_snaps.has_value()},
  };

  for (const auto& [name, given] : js_only) {
    if (given && !config.js)
      return std::unexpected(std::format("{} applies to JS apps only", name));
  }

  return {};
}

Applied check_update_flags(const Flags& flags, const AppConfig& config) {
  const bool wants_update = flags.after_snap || flags.after_tree || flags.bench_updates != 0 ||
                            flags.update_after_ms != 0 || flags.update_after_frames != 0;

  if (wants_update && config.update_function.empty()) {
    return std::unexpected(
        "--after-snap, --after-tree, --bench-updates, --update-after-ms and --update-after-frames "
        "need an app with an update function");
  }

  if (flags.bench_updates != 0 && (flags.after_snap || flags.after_tree)) {
    return std::unexpected("--bench-updates cannot be used with --after-snap or --after-tree");
  }

  return {};
}

Applied check_js(const Flags& flags, const AppConfig& config) {
  if (auto only = check_js_only(flags, config); !only) return only;

  return check_update_flags(flags, config);
}

Applied check_dev_flags(const Flags& flags) {
  if ((flags.dev_parent || flags.dev_snaps) && !flags.dev) {
    return std::unexpected("--dev-parent and --dev-snaps need --dev");
  }

  return {};
}

Applied check_bench_and_dev(const Flags& flags) {
  if (auto bench = check_bench(flags); !bench) return bench;

  return check_dev_flags(flags);
}

Applied check_clock_and_scale(const Flags& flags) {
  if (flags.scale && !flags.headless() && !flags.list_scenes) {
    return std::unexpected("--scale applies to --snap, --tree, --hit and --drive only");
  }

  if (flags.at && !flags.headless()) {
    return std::unexpected(
        "--at applies to --snap, --tree, --hit and --script only: a window uses the real clock");
  }

  if (flags.services && !flags.headless()) {
    return std::unexpected(
        "--services applies to headless runs only: a window calls the app's real services");
  }

  return {};
}

Applied check_conflicts(const Flags& flags) {
  if (auto drive = check_drive(flags); !drive) return drive;
  const bool offscreen = flags.headless() || flags.list_scenes;

  if (offscreen && !flags.windowed_only.empty()) {
    return std::unexpected(std::format("{} cannot be used with {}", flags.windowed_only.front(),
                                       offscreen_flag(flags)));
  }

  if (auto checked = check_bench_and_dev(flags); !checked) return checked;

  return check_clock_and_scale(flags);
}

Applied check_device_size(const Flags& flags, LogicalSize size) {
  const float scale = flags.scale.value_or(1);
  const float width = std::round(size.width * scale);
  const float height = std::round(size.height * scale);
  const auto limit = static_cast<float>(kMaxDeviceSide);

  if (width > limit || height > limit) {
    return std::unexpected(
        std::format("--size {}x{} at scale {} is {}x{} pixels, and the largest side is {} pixels",
                    size.width, size.height, scale, width, height, kMaxDeviceSide));
  }

  return {};
}

}  // namespace

std::string one_line(std::string text) {
  std::ranges::replace(text, '\n', ' ');
  std::ranges::replace(text, '\r', ' ');

  return text;
}

std::expected<Flags, std::string> parse_flags(std::span<const char* const> args) {
  Flags flags;

  for (auto arg = args.begin(); arg != args.end(); ++arg) {
    const std::string_view name = *arg;
    const FlagDef* def = find_flag(name);

    if (def == nullptr) {
      return std::unexpected(std::format("unknown flag {}", one_line(std::string(name))));
    }

    std::string_view value;

    if (def->takes_value) {
      const auto next = std::next(arg);
      const bool missing = next == args.end() || std::string_view(*next).starts_with("--");

      if (missing) return std::unexpected(std::format("{} needs a value", name));
      value = *next;
      arg = next;
    }

    if (def->windowed_only) flags.windowed_only.push_back(def->name);

    if (auto applied = def->apply(flags, value); !applied) {
      return std::unexpected(one_line(applied.error()));
    }
  }

  return flags;
}

std::expected<void, std::string> validate_flags(const Flags& flags, const AppConfig& config,
                                                LogicalSize size) {
  if (flags.scene) {
    const bool known = std::ranges::find(config.scenes, *flags.scene) != config.scenes.end();

    if (!known) {
      return std::unexpected(
          one_line(std::format("unknown scene \"{}\": {}", *flags.scene, known_scenes(config))));
    }
  }

  if (auto conflict = check_conflicts(flags); !conflict) return conflict;

  if (auto js = check_js(flags, config); !js) return js;

  if (flags.font_dir) {
    std::error_code error;

    if (!std::filesystem::is_directory(*flags.font_dir, error)) {
      return std::unexpected(
          one_line(std::format("--font-dir {} is not a directory", flags.font_dir->string())));
    }
  }

  return check_device_size(flags, size);
}

std::expected<void, std::string> probe_writable(const std::filesystem::path& path) {
  namespace fs = std::filesystem;

  std::error_code error;

  if (path.empty()) return std::unexpected("the path is empty");

  if (fs::is_directory(path, error)) return std::unexpected("the path is a directory");
  const bool existed = fs::exists(path, error);

  if (path.has_parent_path()) {
    fs::create_directories(path.parent_path(), error);

    if (error) return std::unexpected(one_line(error.message()));
  }

  {
    const std::ofstream out(path, std::ios::app);

    if (!out) return std::unexpected("the file cannot be opened for writing");
  }

  if (!existed) fs::remove(path, error);

  return {};
}

}  // namespace scx::detail
