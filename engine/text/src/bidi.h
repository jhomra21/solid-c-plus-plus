#pragma once

#include <SheenBidi/SheenBidi.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "scx/text/paragraph.h"

namespace scx::text {

struct SbParagraphDeleter {
  void operator()(const _SBParagraph* paragraph) const { SBParagraphRelease(paragraph); }
};

/** A part of a line with one direction, as byte offsets in the paragraph. */
struct DirectionRun {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  bool rtl = false;
};

/**
 * The embedding levels of one paragraph (UAX #9). A paragraph whose every level is 0, as all Latin
 * text has, holds no memory for them.
 */
class Bidi {
 public:
  Bidi() = default;

  /** `scratch` is reused from call to call. */
  static Bidi resolve(std::string_view paragraph, Direction direction, std::string& scratch);

  bool rtl() const { return (base_ & 1U) != 0; }
  std::uint8_t level_at(std::size_t offset) const;
  /** Every level is 0. */
  bool flat() const { return paragraph_ == nullptr && base_ == 0; }

  /** Appends a line's runs in visual order, with its trailing white space at the base level. */
  void visual_runs(std::uint32_t start, std::uint32_t end, std::vector<DirectionRun>& out) const;

  std::size_t bytes() const;

 private:
  std::unique_ptr<const _SBParagraph, SbParagraphDeleter> paragraph_;
  std::uint8_t base_ = 0;
};

}  // namespace scx::text