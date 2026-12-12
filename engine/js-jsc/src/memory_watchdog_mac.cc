#include "memory_watchdog_mac.h"

#include <mach/mach.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <format>

namespace scx::js_jsc {

namespace {

constexpr int kOutOfMemoryStatus = 70;
constexpr auto kPollInterval = std::chrono::milliseconds(5);

}  // namespace

std::size_t process_footprint() {
  task_vm_info_data_t info{};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;

  // SAFETY: task_info writes a task_vm_info_data_t through an integer_t pointer; `count` is its
  // size.
  auto* raw = reinterpret_cast<task_info_t>(&info);

  if (task_info(mach_task_self(), TASK_VM_INFO, raw, &count) != KERN_SUCCESS) return 0;

  return static_cast<std::size_t>(info.phys_footprint);
}

MemoryWatchdog::MemoryWatchdog(std::size_t limit_bytes) {
  const std::size_t ceiling = process_footprint() + limit_bytes;

  thread_ = std::thread([this, ceiling] { watch(ceiling); });
}

MemoryWatchdog::~MemoryWatchdog() {
  {
    const std::scoped_lock lock(mutex_);

    stop_ = true;
  }

  wake_.notify_all();
  thread_.join();
}

void MemoryWatchdog::watch(std::size_t ceiling) {
  std::unique_lock lock(mutex_);

  while (!stop_) {
    if (process_footprint() > ceiling) {
      const std::string report = std::format(
          R"({{"type":"fatal","kind":"out_of_memory","location":"jsc footprint","heap":true}})"
          "\n");

      std::fputs(report.c_str(), stderr);
      std::fflush(stderr);
      std::_Exit(kOutOfMemoryStatus);
    }

    wake_.wait_for(lock, kPollInterval, [this] { return stop_; });
  }
}

}  // namespace scx::js_jsc
