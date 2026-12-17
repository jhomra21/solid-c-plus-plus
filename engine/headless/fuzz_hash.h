#pragma once

#include <cstdint>
#include <string>
#include <string_view>

#include "scx/tree/tree.h"

namespace scx::fuzz {

/** A 64-bit hash over words and bytes; the same on every machine. */
class Fnv64 {
 public:
  void add(std::uint32_t word) {
    hash_ ^= word;
    hash_ *= 1099511628211ULL;
    hash_ ^= hash_ >> 29U;
  }

  void add_bytes(std::string_view bytes) {
    add(static_cast<std::uint32_t>(bytes.size()));

    for (const char letter : bytes) {
      hash_ ^= static_cast<unsigned char>(letter);
      hash_ *= 1099511628211ULL;
    }
  }

  std::uint64_t value() const { return hash_; }

 private:
  std::uint64_t hash_ = 14695981039346656037ULL;
};

/**
 * Every field of the tree a batch can change: slots and their generations, links, props, text,
 * listen masks, bindings and the frame number. With layout, also the rects and the layout lists,
 * which a rejected batch must leave alone too; without, only what the decoder writes, so the hash
 * does not depend on how Yoga rounds.
 */
std::uint64_t tree_hash(const tree::Tree& tree, bool with_layout);

std::string hex16(std::uint64_t value);

}  // namespace scx::fuzz
