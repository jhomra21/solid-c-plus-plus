#include "scx/image/sha256.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cstddef>
#include <format>

#include "scx/core/nth.h"

namespace scx::image {

namespace {

constexpr std::size_t kBlockBytes = 64;
constexpr std::size_t kLengthBytes = 8;

using State = std::array<std::uint32_t, 8>;

constexpr State kInitial = {
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
};

constexpr std::array<std::uint32_t, 64> kRound = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

using Schedule = std::array<std::uint32_t, 64>;

/** The message schedule of one block: the 16 big-endian words, then the 48 that follow. */
Schedule schedule_of(std::span<const std::uint8_t> block) {
  Schedule words{};

  for (std::size_t i = 0; i < 16; ++i) {
    std::uint32_t word = 0;

    for (std::size_t byte = 0; byte < 4; ++byte) {
      word = (word << 8U) | nth(block, (i * 4) + byte);
    }

    nth(words, i) = word;
  }

  for (std::size_t i = 16; i < words.size(); ++i) {
    const std::uint32_t a = nth(words, i - 15);
    const std::uint32_t b = nth(words, i - 2);
    const std::uint32_t small0 = std::rotr(a, 7) ^ std::rotr(a, 18) ^ (a >> 3U);
    const std::uint32_t small1 = std::rotr(b, 17) ^ std::rotr(b, 19) ^ (b >> 10U);

    nth(words, i) = nth(words, i - 16) + small0 + nth(words, i - 7) + small1;
  }

  return words;
}

/** One round: the eight working words move down one place, a and e take the new values. */
void round_step(State& v, std::uint32_t k_plus_w) {
  const std::uint32_t big1 =
      std::rotr(nth(v, 4), 6) ^ std::rotr(nth(v, 4), 11) ^ std::rotr(nth(v, 4), 25);

  const std::uint32_t choose = (nth(v, 4) & nth(v, 5)) ^ (~nth(v, 4) & nth(v, 6));

  const std::uint32_t first = nth(v, 7) + big1 + choose + k_plus_w;

  const std::uint32_t big0 =
      std::rotr(nth(v, 0), 2) ^ std::rotr(nth(v, 0), 13) ^ std::rotr(nth(v, 0), 22);

  const std::uint32_t majority =
      (nth(v, 0) & nth(v, 1)) ^ (nth(v, 0) & nth(v, 2)) ^ (nth(v, 1) & nth(v, 2));

  const std::uint32_t second = big0 + majority;

  for (std::size_t i = 7; i > 0; --i) nth(v, i) = nth(v, i - 1);
  nth(v, 4) += first;
  nth(v, 0) = first + second;
}

void compress(State& state, std::span<const std::uint8_t> block) {
  const Schedule words = schedule_of(block);
  State working = state;

  for (std::size_t i = 0; i < words.size(); ++i) {
    round_step(working, nth(kRound, i) + nth(words, i));
  }

  for (std::size_t i = 0; i < state.size(); ++i) nth(state, i) += nth(working, i);
}

}  // namespace

std::string sha256_hex(std::span<const std::uint8_t> bytes) {
  State state = kInitial;
  const std::size_t whole = bytes.size() / kBlockBytes;

  for (std::size_t block = 0; block < whole; ++block) {
    compress(state, bytes.subspan(block * kBlockBytes, kBlockBytes));
  }

  // The rest, one bit, zeros, and the length in bits: one block when it fits after the 0x80, else
  // two.
  const auto rest = bytes.subspan(whole * kBlockBytes);
  std::array<std::uint8_t, kBlockBytes * 2> tail{};

  std::ranges::copy(rest, tail.begin());
  nth(tail, rest.size()) = 0x80;

  const std::size_t tail_bytes =
      rest.size() + 1 + kLengthBytes <= kBlockBytes ? kBlockBytes : tail.size();

  const std::uint64_t bits = static_cast<std::uint64_t>(bytes.size()) * 8;

  for (std::size_t i = 0; i < kLengthBytes; ++i) {
    nth(tail, tail_bytes - 1 - i) = static_cast<std::uint8_t>(bits >> (8 * i));
  }

  const std::span<const std::uint8_t> padded(tail.data(), tail_bytes);

  for (std::size_t block = 0; block < tail_bytes / kBlockBytes; ++block) {
    compress(state, padded.subspan(block * kBlockBytes, kBlockBytes));
  }

  std::string hex;

  for (const std::uint32_t word : state) hex += std::format("{:08x}", word);

  return hex;
}

}  // namespace scx::image
