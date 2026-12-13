#pragma once

#include <cstdint>

namespace scx::stress_daw {

/**
 * How many times the calling thread has called operator new (every form) since it started.
 * alloc_counter.cc replaces the global allocation functions for this executable only, so the
 * engine libraries and the benchmark code are counted exactly as they ship. malloc and the other
 * C allocators are not counted.
 */
std::uint64_t allocation_count();

}  // namespace scx::stress_daw
