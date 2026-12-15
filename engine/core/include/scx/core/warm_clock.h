#pragma once

#include <atomic>
#include <thread>

namespace scx {

/**
 * Keeps one other core busy for as long as it lives, so the CPU clock stays up during a benchmark
 * (D-59). On a quiet Apple Silicon Mac the cores sit at a low clock through a 1 to 3 ms frame
 * burst; with another core busy the same frame takes a third of the time. Only `--bench` makes
 * one, and a shipped app never does. The thread has the default priority and no affinity, so the
 * scheduler puts it on a core other than the frame thread's; it touches no shared state but its
 * stop flag.
 */
class WarmClock {
 public:
  WarmClock() : worker_([this] { spin(); }) {}

  WarmClock(const WarmClock&) = delete;
  WarmClock& operator=(const WarmClock&) = delete;
  WarmClock(WarmClock&&) = delete;
  WarmClock& operator=(WarmClock&&) = delete;

  ~WarmClock() {
    stop_.store(true, std::memory_order_relaxed);
    worker_.join();
  }

 private:
  void spin() const {
    while (!stop_.load(std::memory_order_relaxed)) std::this_thread::yield();
  }

  // Declared before the thread: the thread starts in the constructor's initializer list and reads
  // it.
  std::atomic<bool> stop_{false};
  std::thread worker_;
};

}  // namespace scx
