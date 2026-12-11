#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/geometry.h"

namespace scx::text {

/** One glyph: where its bitmap goes and where it sits in the atlas. */
struct GlyphQuad {
  /** Device pixels, relative to the pen origin: x to the right of it, y down from the baseline. */
  Rect rect;
  /** Atlas rectangle in normalized texture coordinates. */
  Rect uv;
};

/** A shaped line. */
struct TextLayout {
  std::vector<GlyphQuad> glyphs;
  /** Pen advance of the whole line, in device pixels. */
  float width = 0;
  /** Distance from the baseline up to the line top, and down to the line bottom (both positive). */
  float ascent = 0;
  float descent = 0;
};

/** The size of a line of text, from shaping alone: nothing is rasterized. */
struct TextExtent {
  float width = 0;
  float ascent = 0;
  float descent = 0;
};

/** The R8 glyph atlas. `version` changes whenever pixels change, so a GPU copy knows to refresh. */
struct AtlasView {
  PixelSize size;
  std::span<const std::uint8_t> pixels;
  std::uint64_t version = 0;
};

/**
 * Loads one font file, shapes Latin text with HarfBuzz and rasterizes glyphs with FreeType into an
 * atlas (D-15). Hinting is off, so the same font and size give the same pixels on every platform.
 * Phase 0 scope: one font, one line, left to right, shaped once.
 */
class FontEngine {
 public:
  static std::expected<FontEngine, std::string> load(const std::filesystem::path& font_file);

  FontEngine(FontEngine&&) noexcept;
  FontEngine& operator=(FontEngine&&) noexcept;
  FontEngine(const FontEngine&) = delete;
  FontEngine& operator=(const FontEngine&) = delete;
  ~FontEngine();

  /** Shapes `utf8` at `pixel_size` and adds the glyphs it needs to the atlas. */
  std::expected<TextLayout, std::string> shape(std::string_view utf8, float pixel_size);

  /** The same advance width, ascent and descent that `shape` reports, without touching the atlas.
   */
  std::expected<TextExtent, std::string> measure(std::string_view utf8, float pixel_size);

  AtlasView atlas() const;

 private:
  struct Impl;

  explicit FontEngine(std::unique_ptr<Impl> impl);

  std::unique_ptr<Impl> impl_;
};

}  // namespace scx::text
