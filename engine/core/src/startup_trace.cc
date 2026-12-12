#include "scx/core/startup_trace.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <format>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN

#define NOMINMAX

#include <windows.h>
#elifdef __APPLE__
#include <libproc.h>
#include <sys/time.h>
#include <unistd.h>
#endif

namespace scx::startup {

namespace {

using Clock = std::chrono::steady_clock;

struct Mark {
  std::string name;
  double ms = 0;
};

/** Milliseconds since the operating system created this process, or a negative value if unknown. */
double process_age_ms() {
#ifdef _WIN32
  FILETIME created{};
  FILETIME exited{};
  FILETIME kernel{};
  FILETIME user{};
  FILETIME now{};

  if (GetProcessTimes(GetCurrentProcess(), &created, &exited, &kernel, &user) == 0) return -1;
  GetSystemTimePreciseAsFileTime(&now);

  const auto ticks = [](const FILETIME& time) {
    return (static_cast<unsigned long long>(time.dwHighDateTime) << 32U) | time.dwLowDateTime;
  };

  // FILETIME counts 100 ns ticks.
  return static_cast<double>(ticks(now) - ticks(created)) / 10000.0;
#elifdef __APPLE__
  // proc_bsdinfo carries the start time as plain fields; sysctl's kinfo_proc keeps it in a union.
  proc_bsdinfo info{};
  timeval now{};
  const int size = static_cast<int>(sizeof(info));

  if (proc_pidinfo(getpid(), PROC_PIDTBSDINFO, 0, &info, size) != size) return -1;

  gettimeofday(&now, nullptr);

  const double seconds =
      static_cast<double>(now.tv_sec) - static_cast<double>(info.pbi_start_tvsec);

  const double micros =
      static_cast<double>(now.tv_usec) - static_cast<double>(info.pbi_start_tvusec);

  return (seconds * 1000.0) + (micros / 1000.0);
#else
  return -1;
#endif
}

struct State {
  State() {
    const char* value = std::getenv("SCX_TRACE_STARTUP");

    on = value != nullptr && std::string_view(value) == "1";

    if (on) {
      origin = Clock::now();
      pre_main_ms = std::max(0.0, process_age_ms());
    }
  }

  bool on = false;
  Clock::time_point origin;
  double pre_main_ms = 0;
  std::mutex mutex;
  std::vector<Mark> marks;
  std::vector<std::pair<std::string, std::string>> tags;
  bool reported = false;
};

State& state() {
  static State instance;

  return instance;
}

/** Reads the environment and the clocks during static initialization, before main. */
bool load_state() noexcept { return state().on; }

const bool kLoaded = load_state();

double since_origin(const State& current) {
  return current.pre_main_ms +
         std::chrono::duration<double, std::milli>(Clock::now() - current.origin).count();
}

std::string escaped(const std::string& text) {
  std::string out;

  for (const char letter : text) {
    if (letter == '"' || letter == '\\') out += '\\';
    out += letter;
  }

  return out;
}

}  // namespace

bool enabled() { return state().on; }

void mark(std::string_view name) {
  State& current = state();

  if (!current.on) return;
  const std::scoped_lock lock(current.mutex);

  if (current.reported) return;

  const bool known = std::ranges::any_of(
      current.marks, [name](const Mark& existing) { return existing.name == name; });

  if (!known) current.marks.push_back({.name = std::string(name), .ms = since_origin(current)});
}

void tag(std::string_view key, std::string_view value) {
  State& current = state();

  if (!current.on) return;
  const std::scoped_lock lock(current.mutex);

  for (auto& [existing, text] : current.tags) {
    if (existing == key) {
      text = std::string(value);

      return;
    }
  }

  current.tags.emplace_back(std::string(key), std::string(value));
}

void report() {
  State& current = state();

  if (!current.on) return;
  const std::scoped_lock lock(current.mutex);

  if (current.reported) return;
  current.reported = true;
  std::ranges::stable_sort(current.marks, [](const Mark& a, const Mark& b) { return a.ms < b.ms; });
  std::string line = R"({"type":"startup","tags":{)";
  bool first = true;

  for (const auto& [key, value] : current.tags) {
    line += std::format(R"({}"{}":"{}")", first ? "" : ",", escaped(key), escaped(value));
    first = false;
  }

  line += std::format(R"(}},"pre_main_ms":{:.2f},"marks":[)", current.pre_main_ms);
  first = true;

  for (const Mark& item : current.marks) {
    line += std::format(R"({}["{}",{:.2f}])", first ? "" : ",", escaped(item.name), item.ms);
    first = false;
  }

  line += std::format(R"(],"total_ms":{:.2f}}})",
                      current.marks.empty() ? 0.0 : current.marks.back().ms);
  line += '\n';
  std::fputs(line.c_str(), stderr);
}

}  // namespace scx::startup
