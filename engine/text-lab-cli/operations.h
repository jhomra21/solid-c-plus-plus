#pragma once

#include <cstdint>
#include <expected>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "scx/text/font_engine.h"
#include "scx/text/paragraph.h"

namespace scx::text_lab {

/** How much of a layout is printed. */
enum class Detail : std::uint8_t { kSize, kLines, kGlyphs };

/** One thing to do, as README.md lists them. Fields an operation does not use are ignored. */
struct Operation {
  std::string op;
  std::string text;
  /** Names a kept LayoutRef and Layout pointer. */
  std::string name;
  text::TextStyle style;
  text::LineSpec spec;
  /** The bytes of `budget`, and the scale of `frame`. */
  double value = 0;
  Detail detail = Detail::kGlyphs;
};

using Operations = std::vector<Operation>;

std::expected<Operations, std::string> parse_operations(std::string_view json);

/** Runs operations on one engine. */
class Lab {
 public:
  explicit Lab(text::FontEngine& fonts) : fonts_(&fonts) {}

  /** The result as one line of JSON. */
  std::string run(const Operation& operation);

 private:
  struct Kept {
    text::LayoutRef ref;
    const text::Layout* layout = nullptr;
  };

  std::string layout(const Operation& operation);
  std::string measure(const Operation& operation);
  std::string shape(const Operation& operation);
  std::string again(const Operation& operation);
  std::string stats() const;
  std::string control(const Operation& operation);

  text::FontEngine* fonts_;
  std::map<std::string, Kept> kept_;
};

}  // namespace scx::text_lab
