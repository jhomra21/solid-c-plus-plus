#pragma once

#include <cstdint>

namespace scx::fuzz {

/**
 * The fuzzer's own random numbers: SplitMix64 and integer arithmetic only, no std:: distribution
 * (their output differs between standard libraries), so one seed gives one stream on Windows, the
 * Mac and WebAssembly (Phase 2 M1 failure 3).
 */
class Rng {
 public:
  explicit Rng(std::uint64_t seed) : state_(seed) {}

  std::uint64_t next() {
    state_ += 0x9E3779B97F4A7C15ULL;
    std::uint64_t mixed = state_;

    mixed = (mixed ^ (mixed >> 30U)) * 0xBF58476D1CE4E5B9ULL;
    mixed = (mixed ^ (mixed >> 27U)) * 0x94D049BB133111EBULL;

    return mixed ^ (mixed >> 31U);
  }

  std::uint32_t word() { return static_cast<std::uint32_t>(next() >> 32U); }

  /** 0 to count - 1 (0 when count is 0): multiply and shift, a tiny bias and no division. */
  std::uint32_t below(std::uint32_t count) {
    return static_cast<std::uint32_t>((static_cast<std::uint64_t>(word()) * count) >> 32U);
  }

  /** low to high, both included. */
  std::uint32_t between(std::uint32_t low, std::uint32_t high) {
    return low + below(high - low + 1);
  }

  bool percent(std::uint32_t chance) { return below(100) < chance; }

  bool one_in(std::uint32_t count) { return below(count) == 0; }

 private:
  std::uint64_t state_;
};

static_assert(sizeof(Rng) == 8);

/** The seed of one batch's stream, so a batch's words do not depend on how many earlier draws were
 * made. */
inline std::uint64_t mix(std::uint64_t seed, std::uint64_t index) {
  Rng rng(seed ^ (index * 0xD1B54A32D192ED03ULL));

  rng.next();

  return rng.next();
}

}  // namespace scx::fuzz
