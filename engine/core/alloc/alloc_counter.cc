#include "scx/core/alloc_counter.h"

#include <cstdlib>
#include <new>

// Counts every operator new of the frame thread for perf.json's allocsPerFrame (D-58 F). It
// replaces the global operator new and delete, so it is compiled into scx-stress-daw and into no
// library. The storage is malloc and free, which is what the default operator new uses, so memory
// that a library gets from malloc or hands to free keeps working. The aligned forms use the
// platform's aligned allocator, as the default ones do.

namespace scx {

namespace {

// One count per thread, so the frame loop's own allocations are counted exactly, the GPU worker's
// and a driver thread's are not, and no atomic is needed (D-58 H).
std::uint64_t& counter() noexcept {
  constinit thread_local std::uint64_t count = 0;

  return count;
}

}  // namespace

std::uint64_t allocation_count() noexcept { return counter(); }

namespace {

// Tells scx::run (the runner's --bench) that this executable counts. A static initializer, because
// the executable lists this file in its sources and nothing else names it.
const bool kRegistered = [] noexcept {
  allocation_counter() = &allocation_count;

  return true;
}();

}  // namespace

}  // namespace scx

void* operator new(std::size_t size) {
  scx::counter() += 1;

  if (void* block = std::malloc(size == 0 ? 1 : size)) return block;

  throw std::bad_alloc();
}

void* operator new[](std::size_t size) { return operator new(size); }

void* operator new(std::size_t size, std::align_val_t alignment) {
  scx::counter() += 1;
  const auto bytes = static_cast<std::size_t>(alignment);
  const std::size_t wanted = size == 0 ? 1 : size;
#ifdef _WIN32
  if (void* block = _aligned_malloc(wanted, bytes)) return block;
#else
  void* block = nullptr;

  if (posix_memalign(&block, bytes < sizeof(void*) ? sizeof(void*) : bytes, wanted) == 0) {
    return block;
  }
#endif

  throw std::bad_alloc();
}

void* operator new[](std::size_t size, std::align_val_t alignment) {
  return operator new(size, alignment);
}

void operator delete(void* block) noexcept { std::free(block); }

void operator delete[](void* block) noexcept { operator delete(block); }

void operator delete(void* block, std::size_t /*size*/) noexcept { operator delete(block); }

void operator delete[](void* block, std::size_t /*size*/) noexcept { operator delete(block); }

void operator delete(void* block, std::align_val_t /*alignment*/) noexcept {
#ifdef _WIN32
  _aligned_free(block);
#else
  std::free(block);
#endif
}

void operator delete[](void* block, std::align_val_t alignment) noexcept {
  operator delete(block, alignment);
}

void operator delete(void* block, std::size_t /*size*/, std::align_val_t alignment) noexcept {
  operator delete(block, alignment);
}

void operator delete[](void* block, std::size_t /*size*/, std::align_val_t alignment) noexcept {
  operator delete(block, alignment);
}
