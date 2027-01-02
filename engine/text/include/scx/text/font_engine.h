#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/geometry.h"
#include "scx/text/text_ref.h"

namespace scx::text {

class Layout;
struct LineSpec;
struct TextMeasure;
struct TextStyle;

/*
 * Ways the shaped-line cache and the culling that reads it can fail (D-46), written before the
 * code. Each has an E2E check, in tools/e2e/stress-daw.test.ts or tools/e2e/text-cache.test.ts, and
 * the same list is in examples/stress-daw/README.md (items 15 to 24).
 *
 *  1. Stale shaped text after a text, font size or font weight change: a node keeps drawing its
 *     old line.
 *  2. A change of scale (a window moved to another DPI, or --scale) keeps quads or glyph bitmaps
 *     made for the old pixel size.
 *  3. A glyph-atlas reset or a full atlas leaves cached quads pointing at pixels that are gone, or
 *     leaves quads made earlier in the same frame pointing at them.
 *  4. Culling a node whose translated subtree is visible.
 *  5. Culling a node whose children overflow its rect.
 *  6. A live-slot-driven translate moves a node into view and the cull test used the old position.
 *  7. Text ink that extends past its box (side bearings, a column narrower than its line) is
 *     culled while a part of it is on screen.
 *  8. Cache memory growth: no byte budget, or an eviction that frees nothing.
 *  9. measure() and paint disagreeing: layout sizes a line one way and paint draws it another.
 * 10. A size that rounds to 0 26.6 units draws glyphs: FreeType raises it to 1 px, so a text
 *     with no size leaves specks where layout has nothing.
 */

/** One glyph: where its bitmap goes and where it sits in the atlas. */
struct GlyphQuad {
  /** Device pixels, relative to the pen origin: x to the right of it, y down from the baseline. */
  Rect rect;
  /** Atlas rectangle in normalized texture coordinates. */
  Rect uv;
};

/**
 * The same in whole pixels, which is all a bitmap's place can be: half the size, for the quads the
 * cache keeps.
 */
struct PlacedGlyph {
  std::int32_t x = 0;
  std::int32_t y = 0;
  /** The bitmap's place in the atlas, and its size. */
  std::uint16_t u = 0;
  std::uint16_t v = 0;
  std::uint16_t width = 0;
  std::uint16_t height = 0;

  /** `texel` is 1 over the side of the atlas. */
  GlyphQuad quad(float texel) const {
    const auto wide = static_cast<float>(width);
    const auto high = static_cast<float>(height);

    return {
        .rect =
            {
                .x = static_cast<float>(x),
                .y = static_cast<float>(y),
                .width = wide,
                .height = high,
            },
        .uv =
            {
                .x = static_cast<float>(u) * texel,
                .y = static_cast<float>(v) * texel,
                .width = wide * texel,
                .height = high * texel,
            },
    };
  }
};

static_assert(sizeof(PlacedGlyph) == 16, "the cache holds one for each glyph that was painted");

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

/**
 * What the face for a weight can put on screen at one pixel size, in device pixels, from the face
 * alone. `ascent` and `descent` are the ones every shaped line of that size reports. From the
 * face's bounding box: no glyph puts ink more than `ink_left` left of its pen position,
 * `ink_right` right of it, `ink_up` above the baseline or `ink_down` below it, and no glyph
 * advances the pen by more than `max_advance`.
 */
struct FontMetrics {
  float ascent = 0;
  float descent = 0;
  float max_advance = 0;
  float ink_left = 0;
  float ink_right = 0;
  float ink_up = 0;
  float ink_down = 0;
};

/**
 * What the caches of shaped lines and of layouts have done so far, together. Counters only grow;
 * `entries` and `bytes` are now.
 */
struct TextCacheStats {
  /** Lookups that found a line or a layout, by key or by a node's ref. */
  std::uint64_t hits = 0;
  /** Lines and paragraphs that had to be shaped. */
  std::uint64_t misses = 0;
  std::uint64_t evictions = 0;
  /** Calls of `layout` and of the measure functions, which read the text. `cached` reads none. */
  std::uint64_t texts_read = 0;
  /** Times the glyph atlas was emptied: it was full, or the scale changed. */
  std::uint64_t atlas_resets = 0;
  std::size_t entries = 0;
  std::size_t bytes = 0;
  std::size_t budget_bytes = 0;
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

/** A font already in memory (the web has no files to open) and the weight it stands for. */
struct FontData {
  std::vector<std::uint8_t> bytes;
  std::uint32_t weight = 400;
  /** Names the font in an error message. */
  std::string label;
};

/**
 * Loads font files, shapes Latin text with HarfBuzz and rasterizes glyphs with FreeType into an
 * atlas (D-15). Hinting is off, so the same font and size give the same pixels on every platform.
 * Phase 0 scope: one line, left to right. Each loaded file is one face; a request for a weight uses
 * the face whose weight is nearest.
 *
 * Shaped lines are cached (D-46): an LRU keyed by text, face and pixel size in 26.6 units, held to
 * a byte budget. `measure` and `shape` read the same entry, so a line is shaped once however it is
 * first asked for, and `measure` never touches the atlas. A node can keep a `TextRef` to skip the
 * key lookup. The text epoch moves on whenever cached glyph quads stop being trustworthy (an atlas
 * reset, a scale change), and a line rebuilds its quads on its next use.
 */
class FontEngine {
 public:
  /** Default side, in pixels, of the square glyph atlas. */
  static constexpr std::uint32_t kDefaultAtlasSide = 1024;

  /**
   * Default byte budget of the line cache: 8 MiB. A label of the stress scene costs 0.4 KB shaped
   * and 0.7 KB with its glyph quads, so this holds all 10,031 of that scene's lines even when none
   * is culled (6.8 MB), where a smaller budget makes a cyclic scan over them miss every time. A
   * window shows a few hundred lines, so in use it is far below the budget. It is 5% of the 150 MB
   * memory limit, and a bound: the cache never grows past it. Rune holds about 3.25 MiB for its
   * layout and glyph caches together.
   */
  static constexpr std::size_t kDefaultTextCacheBytes = std::size_t{8} * 1024 * 1024;

  /** One face, treated as weight 400 and used for every weight. */
  static std::expected<FontEngine, std::string> load(const std::filesystem::path& font_file,
                                                     std::uint32_t atlas_side = kDefaultAtlasSide);

  /**
   * Several faces of one family. Fails when the list is empty. The atlas is `atlas_side` pixels
   * square (one byte a pixel, in CPU memory and again on the GPU). When it is full the engine
   * empties it (see `begin_retry`), so an app with little text can ask for less.
   */
  static std::expected<FontEngine, std::string> load_family(
      std::span<const FontFile> files, std::uint32_t atlas_side = kDefaultAtlasSide);

  /** Like load_family, from bytes the caller already has. Fails when the list is empty. */
  static std::expected<FontEngine, std::string> load_family_from_memory(
      std::vector<FontData> faces, std::uint32_t atlas_side = kDefaultAtlasSide);

  FontEngine(FontEngine&&) noexcept;
  FontEngine& operator=(FontEngine&&) noexcept;
  FontEngine(const FontEngine&) = delete;
  FontEngine& operator=(const FontEngine&) = delete;
  ~FontEngine();

  /**
   * The line `utf8` makes at `pixel_size` in the face nearest to `weight`, with its glyphs in the
   * atlas. The pointer is good until the next call on this engine. When `ref` is given it is set to
   * the cache entry, for `cached`.
   */
  std::expected<const TextLayout*, std::string> shape(std::string_view utf8, float pixel_size,
                                                      std::uint32_t weight, TextRef* ref = nullptr);

  /**
   * The line a ref names, when it is still valid for `pixel_size` and its glyphs are in the atlas
   * now. Null otherwise, and the caller shapes. It counts as a cache hit.
   */
  const TextLayout* cached(const TextRef& ref, float pixel_size);

  /** The same advance width, ascent and descent that `shape` reports, without touching the atlas.
   */
  std::expected<TextExtent, std::string> measure(std::string_view utf8, float pixel_size,
                                                 std::uint32_t weight);

  /**
   * The text laid out as paragraphs (scx/text/paragraph.h): broken into lines, in visual order and
   * aligned. Every valid UTF-8 text has a layout, so the pointer is never null; it is good until
   * the next `begin_frame`, `reset_text` or destruction. When `ref` is given it is tried first
   * and then set to the entry, so the next call need not hash the text. Nothing is rasterized
   * before `Layout::glyphs`.
   */
  const Layout* layout(std::string_view utf8, const TextStyle& style, const LineSpec& spec,
                       LayoutRef* ref = nullptr);

  /**
   * The layout a ref names, when it is for this style and these lines and still there; null
   * otherwise, and the caller asks `layout`. The text is not looked at: whoever holds the ref sets
   * it to {} when the text changes.
   */
  const Layout* cached(const LayoutRef& ref, const TextStyle& style, const LineSpec& spec);

  /** The same for a caller that knows that the style and the lines have not changed either since
   * the ref was set. It costs one lookup by a number. */
  const Layout* cached(const LayoutRef& ref);

  /** The size of that layout, from the same cache entry. */
  PixelSize measure(std::string_view utf8, const TextStyle& style, const LineSpec& spec);

  /**
   * The lines of that layout in numbers. The shapes are kept for painting, but the layout is not:
   * most of the texts a tree measures are never on the screen, and their layouts would take the
   * room of the shapes. Nor is the shape of a text of one line kept for long when it is painted at
   * another size (`expect_scale`).
   */
  TextMeasure measure_lines(std::string_view utf8, const TextStyle& style, const LineSpec& spec);

  /**
   * What the face for `weight` can put on screen at `pixel_size`, without shaping or rasterizing:
   * bounds on where a line's ink can fall, so a caller can test it against a window before it asks
   * for the line.
   */
  FontMetrics metrics(float pixel_size, std::uint32_t weight) const;

  /** The height of a line with no height of its own: the ascent plus the descent, not rounded. */
  float line_height(float pixel_size, std::uint32_t weight) const;

  /**
   * Says at which scale the texts that are measured from now on will be painted, for a caller that
   * lays out before its first `begin_frame`. At any other scale than 1 the shape of a label that
   * was only measured is not kept for paint. Saying nothing costs memory and changes no result.
   */
  void expect_scale(float device_scale);

  /**
   * Starts a frame at device scale `scale`. A scale different from the last one empties the atlas
   * and moves the epoch on, since glyph bitmaps were made for the old size. Atlas resets are then
   * allowed until `begin_retry`.
   */
  void begin_frame(float scale);

  /**
   * True when the atlas was emptied after `begin_frame`: quads handed out earlier in the frame
   * point at pixels that are gone, so the frame must be made again, after `begin_retry`.
   */
  bool atlas_reset_since_frame() const;

  /** Starts the second try of a frame: a glyph that does not fit is now an error, not a reset. */
  void begin_retry();

  /**
   * Drops every shaped line and empties the atlas, so a reload (scx dev) leaves none of the old
   * app's text behind. Call it between frames: every TextRef a node holds stops being valid, and
   * the next frame shapes what it shows again.
   */
  void reset_text();

  TextCacheStats cache_stats() const;
  void set_cache_budget(std::size_t bytes);

  AtlasView atlas() const;

 private:
  struct Impl;

  explicit FontEngine(std::unique_ptr<Impl> impl);

  std::unique_ptr<Impl> impl_;
};

}  // namespace scx::text
