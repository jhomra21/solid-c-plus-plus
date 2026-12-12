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

/** One font file and the weight (CSS scale, 400 regular, 600 semibold) it stands for. */
struct FontFile {
  std::filesystem::path path;
  std::uint32_t weight = 400;
};

/**
 * Loads font files, shapes Latin text with HarfBuzz and rasterizes glyphs with FreeType into an
 * atlas (D-15). Hinting is off, so the same font and size give the same pixels on every platform.
 * Phase 0 scope: one line, left to right, shaped once. Each loaded file is one face; a request for
 * a weight uses the face whose weight is nearest.
 */
class FontEngine {
 public:
  /** Default side, in pixels, of the square glyph atlas. */
  static constexpr std::uint32_t kDefaultAtlasSide = 1024;

  /** One face, treated as weight 400 and used for every weight. */
  static std::expected<FontEngine, std::string> load(const std::filesystem::path& font_file,
                                                     std::uint32_t atlas_side = kDefaultAtlasSide);

  /**
   * Several faces of one family. Fails when the list is empty. The atlas is `atlas_side` pixels
   * square (one byte a pixel, in CPU memory and again on the GPU), and a glyph that does not fit
   * is an error, so an app with little text can ask for less.
   */
  static std::expected<FontEngine, std::string> load_family(
      std::span<const FontFile> files, std::uint32_t atlas_side = kDefaultAtlasSide);

  FontEngine(FontEngine&&) noexcept;
  FontEngine& operator=(FontEngine&&) noexcept;
  FontEngine(const FontEngine&) = delete;
  FontEngine& operator=(const FontEngine&) = delete;
  ~FontEngine();

  /**
   * Shapes `utf8` at `pixel_size` in the face nearest to `weight` and adds the glyphs it needs to
   * the atlas.
   */
  std::expected<TextLayout, std::string> shape(std::string_view utf8, float pixel_size,
                                               std::uint32_t weight);

  /** The same advance width, ascent and descent that `shape` reports, without touching the atlas.
   */
  std::expected<TextExtent, std::string> measure(std::string_view utf8, float pixel_size,
                                                 std::uint32_t weight);

  AtlasView atlas() const;

 private:
  struct Impl;

  explicit FontEngine(std::unique_ptr<Impl> impl);

  std::unique_ptr<Impl> impl_;
};

}  // namespace scx::text
