// The macOS half of the benchmark harness (D-38). It reads an app's window and watches its pixels
// from outside, so Rune and scx are measured by the same code:
//
//   scx-bench-mac windows <pid> <title bar points>
//   scx-bench-mac pixels <bg RRGGBB> <text RRGGBB> <left,top,right,bottom> <seconds> <title bar
//   points> <exe> [app args...]
//
// The window's bounds include its title bar and the client area does not, and nothing outside the
// app says how tall the bar is (scx's titled window has 32 points, Rune's hello has none), so the
// caller states it.
//
// Both print one JSON line. "pixels" starts the app itself, so t0 is taken just before posix_spawn.
// CGWindowListCreateImage is obsolete in the macOS 15 SDK headers but still answers (it needs the
// Screen Recording permission), so it is looked up with dlsym and not declared by the SDK.
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <crt_externs.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <spawn.h>
#include <sys/wait.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <exception>
#include <optional>
#include <print>
#include <ranges>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/nth.h"

namespace {

constexpr int kBackgroundTolerance = 6;
constexpr int kLabelTolerance = 40;
constexpr int kMatchPixels = 25;
constexpr int kFlashTolerance = 8;
constexpr double kFlashShare = 0.9;
constexpr double kNanosecondsPerMillisecond = 1e6;

using CreateImage = CGImageRef (*)(CGRect, std::uint32_t, std::uint32_t, std::uint32_t);

struct Window {
  CGWindowID id = 0;
  CGRect bounds{};
  double title_bar = 0;
};

struct Rgb {
  int red = 0;
  int green = 0;
  int blue = 0;
};

struct Pixels {
  std::size_t width = 0;
  std::size_t height = 0;
  std::vector<std::uint8_t> rgba;
};

struct Probe {
  Rgb background;
  Rgb label;
  std::array<double, 4> region{};
};

std::uint64_t now_ns() { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

double number_of(CFDictionaryRef dictionary, CFStringRef key) {
  const void* value = CFDictionaryGetValue(dictionary, key);
  double result = 0;

  if (value != nullptr)
    CFNumberGetValue(static_cast<CFNumberRef>(value), kCFNumberDoubleType, &result);

  return result;
}

bool is_app_window(CFDictionaryRef info, pid_t pid, Window& window) {
  CGRect bounds{};
  const void* raw_bounds = CFDictionaryGetValue(info, kCGWindowBounds);

  if (static_cast<pid_t>(number_of(info, kCGWindowOwnerPID)) != pid ||
      number_of(info, kCGWindowLayer) != 0 || raw_bounds == nullptr ||
      !CGRectMakeWithDictionaryRepresentation(static_cast<CFDictionaryRef>(raw_bounds), &bounds)) {
    return false;
  }

  if (bounds.size.width < 50 || bounds.size.height < 50) return false;
  window.id = static_cast<CGWindowID>(number_of(info, kCGWindowNumber));
  window.bounds = bounds;

  return true;
}

// The largest on-screen layer-0 window of the pid, or false when it has none yet.
bool find_window(pid_t pid, double title_bar, Window& best) {
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);

  bool found = false;

  if (list == nullptr) return false;

  for (CFIndex index = 0; index < CFArrayGetCount(list); ++index) {
    Window candidate;

    if (is_app_window(static_cast<CFDictionaryRef>(CFArrayGetValueAtIndex(list, index)), pid,
                      candidate) &&
        (!found || candidate.bounds.size.width * candidate.bounds.size.height >
                       best.bounds.size.width * best.bounds.size.height)) {
      best = candidate;
      best.title_bar = title_bar;
      found = true;
    }
  }

  CFRelease(list);

  return found;
}

double display_scale() {
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(CGMainDisplayID());

  const double scale = static_cast<double>(CGDisplayModeGetPixelWidth(mode)) /
                       static_cast<double>(CGDisplayModeGetWidth(mode));

  CGDisplayModeRelease(mode);

  return scale;
}

CGRect client_of(const Window& window) {
  return CGRectMake(window.bounds.origin.x, window.bounds.origin.y + window.title_bar,
                    window.bounds.size.width, window.bounds.size.height - window.title_bar);
}

bool capture(CGRect rect, CGWindowID id, Pixels& out) {
  // SAFETY: CGWindowListCreateImage has this signature; it is only absent from the SDK headers, not
  // from the system.
  static const auto kCreate =
      reinterpret_cast<CreateImage>(dlsym(RTLD_DEFAULT, "CGWindowListCreateImage"));

  if (kCreate == nullptr) return false;

  CGImageRef image = kCreate(rect, kCGWindowListOptionIncludingWindow, id,
                             kCGWindowImageBoundsIgnoreFraming | kCGWindowImageBestResolution);

  if (image == nullptr) return false;
  out.width = CGImageGetWidth(image);
  out.height = CGImageGetHeight(image);
  out.rgba.assign(out.width * out.height * 4, 0);

  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);

  CGContextRef context =
      CGBitmapContextCreate(out.rgba.data(), out.width, out.height, 8, out.width * 4, space,
                            kCGImageAlphaPremultipliedLast);

  CGContextDrawImage(
      context, CGRectMake(0, 0, static_cast<double>(out.width), static_cast<double>(out.height)),
      image);
  CGContextRelease(context);
  CGColorSpaceRelease(space);
  CGImageRelease(image);

  return out.width > 0 && out.height > 0;
}

bool near(const std::uint8_t* pixel, Rgb color, int tolerance) {
  return std::abs(pixel[0] - color.red) <= tolerance &&
         std::abs(pixel[1] - color.green) <= tolerance &&
         std::abs(pixel[2] - color.blue) <= tolerance;
}

Rgb rgb_of(std::uint32_t value) {
  return Rgb{
      .red = static_cast<int>((value >> 16U) & 0xFFU),
      .green = static_cast<int>((value >> 8U) & 0xFFU),
      .blue = static_cast<int>(value & 0xFFU),
  };
}

struct Counts {
  int label = 0;
  int white = 0;
  int black = 0;
  int total = 0;
};

Counts count_pixels(const Pixels& pixels, const Probe& probe) {
  Counts counts;

  for (std::size_t offset = 0; offset + 3 < pixels.rgba.size(); offset += 4) {
    const std::uint8_t* pixel = pixels.rgba.data() + offset;

    counts.total += 1;
    counts.label += near(pixel, probe.label, kLabelTolerance) ? 1 : 0;
    counts.white +=
        near(pixel, Rgb{.red = 255, .green = 255, .blue = 255}, kFlashTolerance) ? 1 : 0;
    counts.black += near(pixel, Rgb{.red = 0, .green = 0, .blue = 0}, kFlashTolerance) ? 1 : 0;
  }

  return counts;
}

struct Sample {
  bool background_ok = false;
  bool flash = false;
  int matched = 0;
};

// One look at the window: the corner of the client area must be the background, and the label's
// region must hold the label's colour.
bool look(const Window& window, const Probe& probe, Sample& sample) {
  const CGRect client = client_of(window);
  const double centre_x = client.origin.x + (client.size.width / 2);
  const double centre_y = client.origin.y + (client.size.height / 2);
  Pixels corner;
  Pixels region;

  if (!capture(CGRectMake(client.origin.x + 4, client.origin.y + client.size.height - 8, 4, 4),
               window.id, corner))
    return false;

  const double left = scx::nth(probe.region, 0);
  const double top = scx::nth(probe.region, 1);
  const double right = scx::nth(probe.region, 2);
  const double bottom = scx::nth(probe.region, 3);

  if (!capture(CGRectMake(centre_x + left, centre_y + top, right - left, bottom - top), window.id,
               region)) {
    return false;
  }

  const Counts counts = count_pixels(region, probe);

  sample.background_ok = near(corner.rgba.data(), probe.background, kBackgroundTolerance);
  sample.matched = counts.label;
  sample.flash = counts.total > 0 && (counts.white >= kFlashShare * counts.total ||
                                      counts.black >= kFlashShare * counts.total);

  return true;
}

/** The whole text as one number, or nothing. */
template <typename Number>
std::optional<Number> parse_whole(const std::string& text, int base) {
  Number value{};
  const auto* end = text.data() + text.size();
  const auto result = std::from_chars(text.data(), end, value, base);

  if (result.ec != std::errc{} || result.ptr != end) return std::nullopt;

  return value;
}

std::optional<double> parse_double(const std::string& text) {
  double value = 0;
  const auto* end = text.data() + text.size();
  const auto result = std::from_chars(text.data(), end, value);

  if (result.ec != std::errc{} || result.ptr != end) return std::nullopt;

  return value;
}

pid_t spawn_app(const std::string& exe, const std::vector<std::string>& args) {
  posix_spawn_file_actions_t actions{};
  pid_t pid = 0;
  std::vector<char*> argv;

  argv.reserve(args.size() + 1);

  for (const std::string& arg : args) {
    // SAFETY: posix_spawn takes char* const* but never writes through it.
    argv.push_back(const_cast<char*>(arg.c_str()));
  }

  argv.push_back(nullptr);
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0);
  posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);

  const int status =
      posix_spawn(&pid, exe.c_str(), &actions, nullptr, argv.data(), *_NSGetEnviron());

  posix_spawn_file_actions_destroy(&actions);

  return status == 0 ? pid : -1;
}

bool has_exited(pid_t pid) {
  int status = 0;

  return waitpid(pid, &status, WNOHANG) == pid;
}

void stop_app(pid_t pid) {
  int status = 0;

  kill(pid, SIGTERM);
  waitpid(pid, &status, 0);
}

int print_windows(pid_t pid, double title_bar) {
  Window window;
  const double scale = display_scale();

  if (!find_window(pid, title_bar, window)) {
    std::println(R"({{"lines":[]}})");

    return 0;
  }

  const CGRect client = client_of(window);

  std::println(
      R"({{"lines":["{}|{}|{}|{}|{}|{}|window"]}})", static_cast<int>(client.size.width * scale),
      static_cast<int>(client.size.height * scale),
      static_cast<int>(window.bounds.size.width * scale),
      static_cast<int>(window.bounds.size.height * scale), static_cast<int>(96 * scale), window.id);

  return 0;
}

struct Outcome {
  std::uint64_t hit = 0;
  std::uint64_t first_visible = 0;
  int samples = 0;
  int occluded = 0;
  int flash = 0;
  int last_matched = 0;
  bool last_background_ok = false;
  std::vector<double> gaps_ms;
  Window window;
};

void record(Outcome& outcome, const Sample& sample, std::uint64_t at) {
  outcome.samples += 1;
  outcome.flash += sample.flash ? 1 : 0;
  outcome.last_matched = sample.matched;
  outcome.last_background_ok = sample.background_ok;

  if (outcome.first_visible == 0) outcome.first_visible = at;

  if (outcome.hit == 0 && sample.background_ok && sample.matched >= kMatchPixels) outcome.hit = at;
}

Outcome sample_until_label(pid_t pid, double title_bar, const Probe& probe, double seconds) {
  Outcome outcome;
  const std::uint64_t deadline = now_ns() + static_cast<std::uint64_t>(seconds * 1e9);
  std::uint64_t previous = 0;

  while (outcome.hit == 0 && now_ns() < deadline && !has_exited(pid)) {
    Sample sample;

    if (!find_window(pid, title_bar, outcome.window) || !look(outcome.window, probe, sample)) {
      outcome.occluded += 1;
      continue;
    }

    const std::uint64_t at = now_ns();

    if (previous != 0)
      outcome.gaps_ms.push_back(static_cast<double>(at - previous) / kNanosecondsPerMillisecond);
    previous = at;
    record(outcome, sample, at);
  }

  return outcome;
}

double percentile(std::vector<double> values, double fraction) {
  if (values.empty()) return -1;
  std::ranges::sort(values);

  return scx::nth(values,
                  static_cast<std::size_t>(fraction * static_cast<double>(values.size() - 1)));
}

void print_outcome(pid_t pid, std::uint64_t t0, bool exited, const Outcome& outcome) {
  const CGRect client = client_of(outcome.window);
  const double scale = display_scale();

  std::println(
      "{{\"mode\":\"pixels\",\"pid\":{},\"t0Qpc\":{},\"qpcFrequency\":1000000000,\"exited\":{},"
      "\"sample\":{{\"hitQpc\":{},\"firstVisibleQpc\":{},\"samples\":{},\"occluded\":{},"
      "\"flash\":{},\"gapMedianMs\":{:.2f},\"gapMaxMs\":{:.2f},\"clientW\":{},\"clientH\":{},"
      "\"dpi\":{},\"lastMatched\":{},\"lastBgOk\":{}}}}}",
      pid, t0, exited, outcome.hit, outcome.first_visible, outcome.samples, outcome.occluded,
      outcome.flash, percentile(outcome.gaps_ms, 0.5), percentile(outcome.gaps_ms, 1.0),
      static_cast<int>(client.size.width * scale), static_cast<int>(client.size.height * scale),
      static_cast<int>(96 * scale), outcome.last_matched, outcome.last_background_ok);
}

bool parse_region(std::string_view text, std::array<double, 4>& region) {
  std::size_t index = 0;

  for (const auto part : std::views::split(text, ',')) {
    const auto value = parse_double(std::string(part.begin(), part.end()));

    if (!value || index >= region.size()) return false;
    scx::nth(region, index++) = *value;
  }

  return index == region.size();
}

using Args = std::vector<std::string>;

int run_pixels(const Args& args) {
  Probe probe;
  const auto background = parse_whole<std::uint32_t>(scx::nth(args, 2), 16);
  const auto label = parse_whole<std::uint32_t>(scx::nth(args, 3), 16);
  const auto seconds = parse_double(scx::nth(args, 5));
  const auto title_bar = parse_double(scx::nth(args, 6));

  if (!background || !label || !seconds || !title_bar ||
      !parse_region(scx::nth(args, 4), probe.region))
    return 2;
  probe.background = rgb_of(*background);
  probe.label = rgb_of(*label);

  const std::uint64_t t0 = now_ns();
  const pid_t pid = spawn_app(scx::nth(args, 7), Args(args.begin() + 7, args.end()));

  if (pid < 0) return 3;
  const Outcome outcome = sample_until_label(pid, *title_bar, probe, *seconds);
  const bool exited = has_exited(pid);

  print_outcome(pid, t0, exited, outcome);

  if (!exited) stop_app(pid);

  return 0;
}

int run(const Args& args) {
  const std::string mode = args.size() > 1 ? scx::nth(args, 1) : "";

  if (mode == "windows" && args.size() == 4) {
    const auto pid = parse_whole<int>(scx::nth(args, 2), 10);
    const auto title_bar = parse_double(scx::nth(args, 3));

    return pid && title_bar ? print_windows(*pid, *title_bar) : 2;
  }

  if (mode == "pixels" && args.size() >= 8) return run_pixels(args);
  std::println(stderr,
               "usage: scx-bench-mac windows <pid> <title bar> | pixels <bg> <text> <l,t,r,b> "
               "<seconds> <title bar> <exe> [args]");

  return 2;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings.
    return run(Args(argv, argv + argc));
  } catch (...) {
    return 1;
  }
}
