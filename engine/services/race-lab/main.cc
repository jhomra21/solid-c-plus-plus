#include <iostream>
#include <mutex>
#include <span>
#include <string_view>
#include <thread>

namespace {

struct Shared {
  std::mutex mutex;
  int count = 0;
};

void add_without_lock(Shared& shared) { ++shared.count; }

void add_with_lock(Shared& shared) {
  const std::scoped_lock lock(shared.mutex);

  ++shared.count;
}

/** Two threads add to one number. Nothing orders them but the lock, so without it this is a data
 * race whatever the timing. */
int count_on_two_threads(void (*add)(Shared&)) {
  Shared shared;
  std::thread first([&shared, add] { add(shared); });
  std::thread second([&shared, add] { add(shared); });

  first.join();
  second.join();

  return shared.count;
}

}  // namespace

/**
 * Shows whether the thread sanitizer of this build works: `--race` has a data race on purpose and
 * must be reported, `--locked` does the same work under a lock and must not be
 * (tools/e2e/race.test.ts).
 */
int main(int argc, char** argv) {
  try {
    const std::span<char*> args(argv, static_cast<std::size_t>(argc));
    const std::string_view mode = args.size() == 2 ? args.back() : "";

    if (mode != "--race" && mode != "--locked") {
      std::cerr << "usage: scx-race-lab --race | --locked\n";

      return 2;
    }

    std::cout << "count "
              << count_on_two_threads(mode == "--race" ? add_without_lock : add_with_lock) << '\n';

    return std::cout.good() ? 0 : 1;
  } catch (...) {
    return 1;
  }
}
