#include "bidi.h"

#include <algorithm>
#include <array>
#include <span>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "unicode.h"

namespace scx::text {

namespace {

constexpr char32_t kFirstStrongIsolate = 0x2068;
constexpr char32_t kLastSeparator = 0x1E;
constexpr char32_t kFirstSeparator = 0x1C;
constexpr char kUnitSeparator = 0x1F;

/** The last UTF-8 byte of U+2066 and U+2067, whose other bytes are those of U+2068. */
constexpr char kLeftIsolateByte = '\xA6';
constexpr char kRightIsolateByte = '\xA7';

struct SbAlgorithmDeleter {
  void operator()(const _SBAlgorithm* algorithm) const { SBAlgorithmRelease(algorithm); }
};

struct SbLineDeleter {
  void operator()(const _SBLine* line) const { SBLineRelease(line); }
};

/**
 * Every code point below U+0590 is at level 0 in a left-to-right paragraph: none is strong to the
 * right and none is a formatting character. U+0590 starts with the byte 0xD6.
 */
bool needs_levels(std::string_view text, Direction direction) {
  return direction == Direction::kRtl || std::ranges::any_of(text, [](char byte) {
           return static_cast<std::uint8_t>(byte) >= 0xD6U;
         });
}

bool is_strong(SBBidiType type) {
  return type == SBBidiTypeL || type == SBBidiTypeR || type == SBBidiTypeAL;
}

/**
 * Rewrites a paragraph for SheenBidi, keeping every offset.
 *
 * U+2068 becomes the isolate its first strong character asks for (X5c), found here in one pass
 * with a stack of the open isolates. SheenBidi looks ahead from each one to the end of the text
 * when none is closed, which takes time that grows with the square of their number.
 *
 * U+001C to U+001E end a paragraph to UAX #9 and not to UAX #14. They become U+001F, which gets the
 * paragraph's level in the same way and does not end it.
 */
class Rewriter {
 public:
  explicit Rewriter(std::string& text) : text_(&text) {}

  void run() {
    for (std::size_t at = 0; at < text_->size();) {
      const CodePoint point = decode(*text_, at);

      visit(point, at);
      at += point.length;
    }

    while (!open_.empty()) close();
  }

 private:
  static constexpr std::size_t kResolved = static_cast<std::size_t>(-1);

  void visit(const CodePoint& point, std::size_t at) {
    if (point.value >= kFirstSeparator && point.value <= kLastSeparator) {
      nth(*text_, at) = kUnitSeparator;

      return;
    }

    const SBBidiType type = SBCodepointGetBidiType(point.value);

    if (type == SBBidiTypeLRI || type == SBBidiTypeRLI) open_.push_back(kResolved);

    if (point.value == kFirstStrongIsolate) open_.push_back(at);

    if (type == SBBidiTypePDI && !open_.empty()) close();

    if (is_strong(type) && !open_.empty()) decide(type != SBBidiTypeL);
  }

  void decide(bool rtl) {
    std::size_t& isolate = open_.back();

    if (isolate != kResolved) {
      nth(*text_, isolate + 2) = rtl ? kRightIsolateByte : kLeftIsolateByte;
    }

    isolate = kResolved;
  }

  void close() {
    decide(false);
    open_.pop_back();
  }

  std::string* text_;
  std::vector<std::size_t> open_;
};

/** U+2068 in UTF-8. */
constexpr std::array<char, 3> kFirstStrongBytes{'\xE2', '\x81', '\xA8'};

bool needs_rewrite(std::string_view text) {
  return text.contains(std::string_view(kFirstStrongBytes.data(), kFirstStrongBytes.size())) ||
         std::ranges::any_of(text, [](char byte) {
           return static_cast<std::uint8_t>(byte) >= kFirstSeparator &&
                  static_cast<std::uint8_t>(byte) <= kLastSeparator;
         });
}

SBLevel base_level_for(Direction direction) {
  if (direction == Direction::kAuto) return SBLevelDefaultLTR;

  return direction == Direction::kRtl ? 1 : 0;
}

/** Cuts runs to a line, for the plant that orders the whole paragraph. */
void keep_inside(std::uint32_t start, std::uint32_t end, std::vector<DirectionRun>& runs) {
  for (DirectionRun& run : runs) {
    run.start = std::max(run.start, start);
    run.end = std::min(run.end, end);
  }

  std::erase_if(runs, [](const DirectionRun& run) { return run.start >= run.end; });
}

std::span<const SBLevel> levels_of(const _SBParagraph* paragraph) {
  return {SBParagraphGetLevelsPtr(paragraph), SBParagraphGetLength(paragraph)};
}

}  // namespace

Bidi Bidi::resolve(std::string_view paragraph, Direction direction, std::string& scratch) {
  Bidi made;

  if (direction == Direction::kRtl) made.base_ = 1;

  if (paragraph.empty() || !needs_levels(paragraph, direction)) return made;

  if (needs_rewrite(paragraph)) {
    scratch.assign(paragraph);
    Rewriter(scratch).run();
    paragraph = scratch;
  }

  const SBCodepointSequence sequence{
      .stringEncoding = SBStringEncodingUTF8,
      .stringBuffer = paragraph.data(),
      .stringLength = paragraph.size(),
  };

  // The paragraph keeps the algorithm, whose copy of the bidi types its lines read. Neither reads
  // the string again.
  const std::unique_ptr<const _SBAlgorithm, SbAlgorithmDeleter> algorithm(
      SBAlgorithmCreate(&sequence));

  if (!algorithm) return made;
  made.paragraph_.reset(
      SBAlgorithmCreateParagraph(algorithm.get(), 0, paragraph.size(), base_level_for(direction)));

  if (!made.paragraph_) return made;
  made.base_ = SBParagraphGetBaseLevel(made.paragraph_.get());

  const bool flat = std::ranges::all_of(levels_of(made.paragraph_.get()),
                                        [](SBLevel level) { return level == 0; });

  if (made.base_ == 0 && flat) made.paragraph_.reset();

  return made;
}

std::uint8_t Bidi::level_at(std::size_t offset) const {
  if (!paragraph_) return base_;
  const auto levels = levels_of(paragraph_.get());

  return offset < levels.size() ? nth(levels, offset) : base_;
}

void Bidi::visual_runs(std::uint32_t start, std::uint32_t end,
                       std::vector<DirectionRun>& out) const {
  if (start >= end) return;

  const bool of_paragraph = planted::active(planted::kBidiOrdersParagraph) && paragraph_;
  const std::size_t from = of_paragraph ? 0 : start;
  const std::size_t to = of_paragraph ? SBParagraphGetLength(paragraph_.get()) : end;

  const std::unique_ptr<const _SBLine, SbLineDeleter> line(
      paragraph_ ? SBParagraphCreateLine(paragraph_.get(), from, to - from) : nullptr);

  if (!line) {
    out.push_back({.start = start, .end = end, .rtl = rtl()});

    return;
  }

  for (const SBRun& run :
       std::span<const SBRun>(SBLineGetRunsPtr(line.get()), SBLineGetRunCount(line.get()))) {
    out.push_back({
        .start = static_cast<std::uint32_t>(run.offset),
        .end = static_cast<std::uint32_t>(run.offset + run.length),
        .rtl = (run.level & 1U) != 0,
    });
  }

  if (of_paragraph) keep_inside(start, end, out);

  if (planted::active(planted::kBidiSkipsL2)) std::ranges::sort(out, {}, &DirectionRun::start);
}

std::size_t Bidi::bytes() const {
  // A level and a bidi type for each byte of text, and the two objects that hold them.
  constexpr std::size_t kObjects = 256;

  return paragraph_ ? (2 * SBParagraphGetLength(paragraph_.get())) + kObjects : 0;
}

}  // namespace scx::text