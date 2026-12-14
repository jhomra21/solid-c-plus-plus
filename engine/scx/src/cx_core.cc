#include <algorithm>

#include "scx/scx.h"

namespace scx::detail {

void CxCore::fail(std::string message) {
  if (error.empty()) error = std::move(message);
}

void CxCore::add_timer(Millis delay, std::function<void()> run) {
  const Millis start = clock != nullptr ? clock->now() : 0;

  timers.push_back(
      {.due = start + std::max<Millis>(delay, 0), .seq = next_seq++, .run = std::move(run)});
}

namespace {

/** Earlier first; timers due together run in the order they were set. */
bool before(const CxCore::Timer& a, const CxCore::Timer& b) {
  return a.due != b.due ? a.due < b.due : a.seq < b.seq;
}

}  // namespace

std::optional<Millis> CxCore::next_due() const {
  const auto first = std::ranges::min_element(timers, before);

  if (first == timers.end()) return std::nullopt;

  return first->due;
}

std::function<void()> CxCore::take_due(Millis now) {
  const auto first = std::ranges::min_element(timers, before);

  if (first == timers.end() || first->due > now) return {};
  std::function<void()> run = std::move(first->run);

  timers.erase(first);

  return run;
}

}  // namespace scx::detail
