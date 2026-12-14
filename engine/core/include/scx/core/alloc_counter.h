#pragma once

#include <cstdint>

namespace scx {

/**
 * How many times the calling thread has called operator new (every form) since it started.
 * alloc_counter.cc replaces the global allocation functions for this executable only, so the
 * engine libraries and the benchmark code are counted exactly as they ship. malloc and the other
 * C allocators are not counted.
 */
std::uint64_t allocation_count() noexcept;

/** Returns how many times the calling thread has called operator new. */
using AllocationCounter = std::uint64_t (*)() noexcept;

/**
 * The counter the executable linked, or null. An executable that wants allocations per frame in
 * perf.json (D-58 F) lists engine/core/alloc/alloc_counter.cc in its sources, which replaces the
 * global operator new for that executable and sets this when it starts. The runner never links
 * the replacement itself, so apps that do not ask keep the toolchain's allocator.
 */
inline AllocationCounter& allocation_counter() noexcept {
  static AllocationCounter counter = nullptr;

  return counter;
}

}  // namespace scx
