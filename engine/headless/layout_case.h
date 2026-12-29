#pragma once

#include <yoga/Yoga.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>

#include "fuzz_hash.h"

namespace scx::fuzz {

/** What the texts of a tree measure: one size whatever they are asked (scx text today, and marked
 * so for Yoga), a height that depends on the width, or both kinds, with edits that change the kind.
 */
enum class TextKind : std::uint8_t { kFixed, kWrap, kMixed };

struct LayoutOptions {
  std::uint64_t seed = 0;
  TextKind text = TextKind::kFixed;
  /** Links the children of an edited node again, as engine/tree does, and resizes at the end. */
  bool relink = false;
  /** Nests every box in the last one, so Yoga visits a node more often than it keeps visits. */
  bool deep = false;
};

/**
 * Edits random trees straight on Yoga, lays them out after each edit, and compares the end with a
 * fresh tree of the same styles, bit for bit. A case depends on the options and its number alone.
 */
class LayoutFuzzer {
 public:
  explicit LayoutFuzzer(const LayoutOptions& options);

  /** Runs one case: what differs, or empty when nothing does. */
  std::string run(std::uint64_t index);

  /** A hash of every fresh layout so far, to see that a change of Yoga left those alone. */
  std::uint64_t fresh_hash() const { return fresh_.value(); }

  /** The most visits a node kept. Read from inside Yoga, because no layout shows it. */
  std::size_t most_visits() const { return most_visits_; }

 private:
  struct ConfigDeleter {
    void operator()(YGConfigRef config) const { YGConfigFree(config); }
  };

  LayoutOptions options_;
  std::unique_ptr<YGConfig, ConfigDeleter> config_;
  Fnv64 fresh_;
  std::size_t most_visits_ = 0;
};

}  // namespace scx::fuzz
