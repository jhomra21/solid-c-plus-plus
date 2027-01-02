#include "scx/text/font_engine.h"

#include <ft2build.h>
#include FT_FREETYPE_H

#include <hb-ot.h>
#include <hb.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <limits>
#include <map>
#include <string>
#include <tuple>
#include <utility>

#include "atlas.h"
#include "face.h"
#include "layouter.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/text/paragraph.h"
#include "text_cache.h"

namespace scx::text {

namespace {

/** FreeType and HarfBuzz both count in 26.6 fixed point here: 64 units per pixel. */
constexpr float kUnitsPerPixel = 64.0F;

struct FtLibraryDeleter {
  void operator()(FT_LibraryRec_* library) const { FT_Done_FreeType(library); }
};

struct CachedGlyph {
  PlacedGlyph place;
  bool visible = false;
};

/** Face index, glyph id and size in 26.6 units. */
using GlyphKey = std::tuple<std::size_t, std::uint32_t, std::uint32_t>;

std::expected<std::vector<std::uint8_t>, std::string> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::unexpected("cannot open font " + path.string());

  return std::vector<std::uint8_t>(std::istreambuf_iterator<char>(file),
                                   std::istreambuf_iterator<char>());
}

/** The error `rasterize` gives when a glyph does not fit; `ensure_quads` looks for it. */
constexpr const char* kAtlasFull = "glyph atlas is full";

/** A place in the atlas is kept in 16 bits. */
std::expected<void, std::string> check_side(std::uint32_t atlas_side) {
  if (atlas_side == 0) return std::unexpected("the glyph atlas needs a positive size");

  if (atlas_side > std::numeric_limits<std::uint16_t>::max()) {
    return std::unexpected("the glyph atlas is at most 65535 pixels wide");
  }

  return {};
}

std::uint32_t scaled_units(float pixel_size) {
  return static_cast<std::uint32_t>(std::lround(pixel_size * kUnitsPerPixel));
}

std::uint32_t weight_distance(std::uint32_t a, std::uint32_t b) { return a > b ? a - b : b - a; }

}  // namespace

struct FontEngine::Impl final : GlyphSource {
  explicit Impl(std::uint32_t atlas_side) : atlas(atlas_side), atlas_side(atlas_side) {}

  std::unique_ptr<FT_LibraryRec_, FtLibraryDeleter> library;
  std::vector<std::unique_ptr<Face>> faces;
  Atlas atlas;
  std::uint32_t atlas_side;
  // PERF: no profile backs this choice. It is looked up once per glyph when a line's quads are made
  // (a cached line keeps them), not per frame; a flat hash map is the change if a profile of the
  // first layout shows these lookups.
  std::map<GlyphKey, CachedGlyph> glyphs;
  TextCache lines{FontEngine::kDefaultTextCacheBytes};
  /** Moves on when cached glyph quads stop being trustworthy; starts at 1 so 0 means "none". */
  std::uint32_t epoch = 1;
  std::uint32_t frame_epoch = 1;
  float frame_scale = 0;
  bool reset_allowed = true;
  std::uint64_t atlas_resets = 0;
  /** One buffer for every shape call; `hb_buffer_clear_contents` empties it. */
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> shaping{hb_buffer_create()};
  hb_language_t english = hb_language_from_string("en", -1);

  std::expected<void, std::string> add_face(const FontFile& file);
  std::expected<void, std::string> add_bytes(std::vector<std::uint8_t> bytes, std::uint32_t weight,
                                             const std::string& label);
  std::size_t face_index(std::uint32_t weight) const;
  std::expected<void, std::string> set_size(std::size_t index, float pixel_size);
  std::expected<CachedGlyph, std::string> glyph(std::size_t index, std::uint32_t id,
                                                float pixel_size);
  std::expected<CachedGlyph, std::string> rasterize(std::size_t index, std::uint32_t id);
  hb_buffer_t* shape_buffer(std::size_t index, std::string_view utf8);
  std::expected<CachedLine*, std::string> line_for(std::string_view utf8, float pixel_size,
                                                   std::uint32_t weight, TextRef* ref);
  std::expected<CachedLine*, std::string> shape_line(TextKey key, float pixel_size);
  std::expected<void, std::string> ensure_quads(CachedLine& line, float pixel_size);
  std::expected<void, std::string> fill_quads(CachedLine& line, float pixel_size);
  void reset_atlas();

  FaceChain chain_for(float weight) const override;
  std::uint32_t fonts_epoch() const override { return static_cast<std::uint32_t>(faces.size()); }
  std::uint32_t atlas_epoch() const override { return epoch; }
  Placement place(std::uint32_t face, std::uint32_t id, std::int32_t size_units,
                  PlacedGlyph& quad) override;
  void make_room() override;
  std::size_t layout_room() const override;
  void layouts_take(std::size_t bytes) override;
  std::size_t budget_beside(std::size_t taken) const;
  void share_budget(const CachedLine& line);
  bool too_large(const Face& face, std::uint32_t id) const;

  /** What `lines` and `layouts` may take together. */
  std::size_t text_budget = FontEngine::kDefaultTextCacheBytes;
  Layouter layouts{*this};
};

std::expected<void, std::string> FontEngine::Impl::add_face(const FontFile& file) {
  auto bytes = read_file(file.path);

  if (!bytes) return std::unexpected(bytes.error());

  return add_bytes(std::move(*bytes), file.weight, file.path.string());
}

std::expected<void, std::string> FontEngine::Impl::add_bytes(std::vector<std::uint8_t> bytes,
                                                             std::uint32_t weight,
                                                             const std::string& label) {
  if (!library) {
    FT_Library raw_library = nullptr;

    if (FT_Init_FreeType(&raw_library) != 0) return std::unexpected("FT_Init_FreeType failed");
    library.reset(raw_library);
  }

  auto made = std::make_unique<Face>();

  made->weight = weight;
  made->bytes = std::move(bytes);
  FT_Face raw_face = nullptr;

  if (FT_New_Memory_Face(library.get(), made->bytes.data(),
                         static_cast<FT_Long>(made->bytes.size()), 0, &raw_face) != 0) {
    return std::unexpected("FreeType cannot parse the font " + label);
  }

  made->face.reset(raw_face);
  // SAFETY: HarfBuzz reads the font through a const char* view of the same bytes; it never writes.
  made->blob.reset(hb_blob_create(reinterpret_cast<const char*>(made->bytes.data()),
                                  static_cast<unsigned int>(made->bytes.size()),
                                  HB_MEMORY_MODE_READONLY, nullptr, nullptr));
  made->hb_face.reset(hb_face_create(made->blob.get(), 0));
  made->hb_font.reset(hb_font_create(made->hb_face.get()));
  hb_face_t* const shaped = made->hb_face.get();

  made->emoji = hb_ot_color_has_layers(shaped) != 0 || hb_ot_color_has_paint(shaped) != 0 ||
                hb_ot_color_has_png(shaped) != 0 || hb_ot_color_has_svg(shaped) != 0;
  faces.push_back(std::move(made));
  // A ref finds its layout by a number alone, so none may be left from before the face.
  layouts.clear();

  return {};
}

std::size_t FontEngine::Impl::face_index(std::uint32_t weight) const {
  std::size_t best = 0;

  for (std::size_t index = 1; index < faces.size(); ++index) {
    if (weight_distance(nth(faces, index)->weight, weight) <
        weight_distance(nth(faces, best)->weight, weight)) {
      best = index;
    }
  }

  return best;
}

std::expected<void, std::string> FontEngine::Impl::set_size(std::size_t index, float pixel_size) {
  Face& target = *nth(faces, index);
  const std::uint32_t units = scaled_units(pixel_size);

  // 0 also stands for a face whose size is not known.
  if (units != 0 && target.sized_units == units) return {};

  if (FT_Set_Char_Size(target.face.get(), 0, static_cast<FT_F26Dot6>(units), 72, 72) != 0) {
    target.sized_units = 0;

    return std::unexpected("FT_Set_Char_Size failed");
  }

  const int scale = static_cast<int>(units);

  hb_font_set_scale(target.hb_font.get(), scale, scale);
  target.sized_units = units;

  return {};
}

std::expected<CachedGlyph, std::string> FontEngine::Impl::rasterize(std::size_t index,
                                                                    std::uint32_t id) {
  FT_FaceRec_* face = nth(faces, index)->face.get();

  if (FT_Load_Glyph(face, id, FT_LOAD_RENDER | FT_LOAD_NO_HINTING) != 0) {
    return std::unexpected("FT_Load_Glyph failed");
  }

  const auto* slot = face->glyph;
  const FT_Bitmap& bitmap = slot->bitmap;

  if (bitmap.width == 0 || bitmap.rows == 0) return CachedGlyph{};
  const std::size_t length = static_cast<std::size_t>(bitmap.pitch) * bitmap.rows;

  const auto placed = atlas.add(bitmap.width, bitmap.rows, static_cast<std::uint32_t>(bitmap.pitch),
                                std::span<const std::uint8_t>(bitmap.buffer, length));

  if (!placed) return std::unexpected(kAtlasFull);

  return CachedGlyph{
      .place =
          {
              .x = slot->bitmap_left,
              .y = -slot->bitmap_top,
              .u = static_cast<std::uint16_t>(placed->x),
              .v = static_cast<std::uint16_t>(placed->y),
              .width = static_cast<std::uint16_t>(bitmap.width),
              .height = static_cast<std::uint16_t>(bitmap.rows),
          },
      .visible = true,
  };
}

std::expected<CachedGlyph, std::string> FontEngine::Impl::glyph(std::size_t index, std::uint32_t id,
                                                                float pixel_size) {
  const GlyphKey key{index, id, scaled_units(pixel_size)};
  const auto found = glyphs.find(key);

  if (found != glyphs.end()) return found->second;
  auto made = rasterize(index, id);

  if (made) glyphs.emplace(key, *made);

  return made;
}

FaceChain FontEngine::Impl::chain_for(float weight) const {
  constexpr float kHeaviest = 1000;
  // The comparison is false for a NaN, which then counts as regular.
  const float wanted = weight >= 0 ? std::clamp(weight, 0.0F, kHeaviest) : 400.0F;

  return {
      .faces = faces,
      .primary = static_cast<std::uint32_t>(face_index(static_cast<std::uint32_t>(wanted))),
  };
}

/** Whether a glyph's outline cannot fit the atlas, so it need not be rasterized to find out. */
bool FontEngine::Impl::too_large(const Face& face, std::uint32_t id) const {
  hb_glyph_extents_t box{};

  if (hb_font_get_glyph_extents(face.hb_font.get(), id, &box) == 0) return false;
  const std::int64_t limit = std::int64_t{atlas_side} * 64;

  return box.width > limit || -std::int64_t{box.height} > limit;
}

namespace {

Placement put(const CachedGlyph& glyph, PlacedGlyph& quad) {
  quad = glyph.place;

  return glyph.visible ? Placement::kPlaced : Placement::kNothing;
}

}  // namespace

Placement FontEngine::Impl::place(std::uint32_t face, std::uint32_t id, std::int32_t size_units,
                                  PlacedGlyph& quad) {
  const float pixel_size = static_cast<float>(size_units) / kUnitsPerPixel;
  const Face& from = *nth(faces, face);

  if (size_units == 0) return Placement::kNothing;

  // Before the face is asked how large the glyph is, which reads its outline.
  if (const auto found = glyphs.find({face, id, scaled_units(pixel_size)}); found != glyphs.end()) {
    return put(found->second, quad);
  }

  if (!set_size(face, pixel_size) || too_large(from, id)) return Placement::kNothing;
  const auto made = glyph(face, id, pixel_size);

  if (!made) {
    const FT_Bitmap& bitmap = from.face->glyph->bitmap;
    const bool fits = bitmap.width < atlas_side && bitmap.rows < atlas_side;

    return made.error() == kAtlasFull && fits ? Placement::kFull : Placement::kNothing;
  }

  return put(*made, quad);
}

void FontEngine::Impl::make_room() {
  if (reset_allowed) reset_atlas();
}

/**
 * What one user of the budget may have when the other has taken `taken`: the rest, and never less
 * than half, or the one that filled it first would leave the other to shape its texts every frame.
 */
std::size_t FontEngine::Impl::budget_beside(std::size_t taken) const {
  return text_budget - std::min(text_budget / 2, taken);
}

std::size_t FontEngine::Impl::layout_room() const { return budget_beside(lines.stats().bytes); }

/** After `line` was made or grew: layouts past their part go, and then other lines. */
void FontEngine::Impl::share_budget(const CachedLine& line) {
  layouts.make_way();
  lines.set_budget(budget_beside(layouts.cache().bytes()), &line);
}

void FontEngine::Impl::layouts_take(std::size_t bytes) { lines.set_budget(budget_beside(bytes)); }

FontEngine::FontEngine(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

FontEngine::FontEngine(FontEngine&&) noexcept = default;

FontEngine& FontEngine::operator=(FontEngine&&) noexcept = default;

FontEngine::~FontEngine() = default;

std::expected<FontEngine, std::string> FontEngine::load(const std::filesystem::path& font_file,
                                                        std::uint32_t atlas_side) {
  const FontFile file{.path = font_file, .weight = 400};

  return load_family(std::span<const FontFile>(&file, 1), atlas_side);
}

std::expected<FontEngine, std::string> FontEngine::load_family(std::span<const FontFile> files,
                                                               std::uint32_t atlas_side) {
  if (files.empty()) return std::unexpected("no font files given");

  if (auto sized = check_side(atlas_side); !sized) return std::unexpected(sized.error());
  auto impl = std::make_unique<Impl>(atlas_side);

  for (const FontFile& file : files) {
    if (auto done = impl->add_face(file); !done) return std::unexpected(done.error());
  }

  return FontEngine(std::move(impl));
}

std::expected<FontEngine, std::string> FontEngine::load_family_from_memory(
    std::vector<FontData> faces, std::uint32_t atlas_side) {
  if (faces.empty()) return std::unexpected("no font data given");

  if (auto sized = check_side(atlas_side); !sized) return std::unexpected(sized.error());
  auto impl = std::make_unique<Impl>(atlas_side);

  for (FontData& face : faces) {
    if (auto done = impl->add_bytes(std::move(face.bytes), face.weight, face.label); !done) {
      return std::unexpected(done.error());
    }
  }

  return FontEngine(std::move(impl));
}

AtlasView FontEngine::atlas() const {
  return {
      .size = impl_->atlas.size(),
      .pixels = impl_->atlas.pixels(),
      .version = impl_->atlas.version(),
  };
}

hb_buffer_t* FontEngine::Impl::shape_buffer(std::size_t index, std::string_view utf8) {
  hb_buffer_t* buffer = shaping.get();

  // Clearing also resets direction, script and language, so they are set again every time.
  hb_buffer_clear_contents(buffer);
  hb_buffer_add_utf8(buffer, utf8.data(), static_cast<int>(utf8.size()), 0,
                     static_cast<int>(utf8.size()));
  hb_buffer_set_direction(buffer, HB_DIRECTION_LTR);
  hb_buffer_set_script(buffer, HB_SCRIPT_LATIN);
  hb_buffer_set_language(buffer, english);
  hb_shape(nth(faces, index)->hb_font.get(), buffer, nullptr, 0);

  return buffer;
}

void FontEngine::Impl::reset_atlas() {
  atlas.reset();
  glyphs.clear();
  ++epoch;
  ++atlas_resets;
}

std::expected<CachedLine*, std::string> FontEngine::Impl::shape_line(TextKey key,
                                                                     float pixel_size) {
  const std::size_t index = key.face;

  // Rounded to 26.6 units like the key, so a line is the same whatever float asked for it.
  pixel_size = static_cast<float>(key.units) / kUnitsPerPixel;

  if (auto sized = set_size(index, pixel_size); !sized) return std::unexpected(sized.error());
  hb_buffer_t* const buffer = shape_buffer(index, key.text);
  unsigned int count = 0;
  const hb_glyph_info_t* infos = hb_buffer_get_glyph_infos(buffer, &count);
  const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer, &count);
  const FT_FaceRec_& face = *nth(faces, index)->face;
  const auto em = static_cast<float>(face.units_per_EM);

  CachedLine line{
      .key = std::move(key),
      .layout =
          {
              .ascent = static_cast<float>(face.ascender) * pixel_size / em,
              .descent = -static_cast<float>(face.descender) * pixel_size / em,
          },
  };

  line.glyphs.reserve(count);
  float pen = 0;

  for (unsigned int position = 0; position < count; ++position) {
    // Whole-pixel pen positions: the atlas bitmaps are rendered with no sub-pixel offset.
    line.glyphs.push_back({
        .id = infos[position].codepoint,
        .x = std::round(pen + (static_cast<float>(positions[position].x_offset) / kUnitsPerPixel)),
        .y = -std::round(static_cast<float>(positions[position].y_offset) / kUnitsPerPixel),
    });
    pen += static_cast<float>(positions[position].x_advance) / kUnitsPerPixel;
  }

  line.layout.width = pen;

  return &lines.insert(std::move(line));
}

std::expected<CachedLine*, std::string> FontEngine::Impl::line_for(std::string_view utf8,
                                                                   float pixel_size,
                                                                   std::uint32_t weight,
                                                                   TextRef* ref) {
  const auto units = scaled_units(pixel_size);

  TextKey key{
      .text = std::string(utf8),
      .face = static_cast<std::uint32_t>(face_index(weight)),
      .units = units,
  };

  CachedLine* line = lines.find(key);

  if (line == nullptr) {
    auto shaped = shape_line(std::move(key), pixel_size);

    if (!shaped) return shaped;
    line = *shaped;
    share_budget(*line);
  }

  if (ref != nullptr) *ref = {.id = line->id, .epoch = epoch, .size_units = units};

  return line;
}

std::expected<void, std::string> FontEngine::Impl::fill_quads(CachedLine& line, float pixel_size) {
  const std::size_t index = line.key.face;

  if (auto sized = set_size(index, pixel_size); !sized) return std::unexpected(sized.error());
  line.layout.glyphs.clear();
  line.quads_epoch = 0;

  // FreeType raises a size under 1 px to 1 px, so a line with no size would still draw specks.
  if (line.key.units == 0) {
    line.quads_epoch = epoch;

    return {};
  }

  for (const ShapedGlyph& placed : line.glyphs) {
    auto made = glyph(index, placed.id, pixel_size);

    if (!made) return std::unexpected(made.error());

    if (!made->visible) continue;
    GlyphQuad quad = made->place.quad(1.0F / static_cast<float>(atlas_side));

    quad.rect.x += placed.x;
    quad.rect.y += placed.y;
    line.layout.glyphs.push_back(quad);
  }

  line.quads_epoch = epoch;

  return {};
}

std::expected<void, std::string> FontEngine::Impl::ensure_quads(CachedLine& line,
                                                                float pixel_size) {
  if (line.quads_epoch == epoch) return {};
  auto built = fill_quads(line, pixel_size);

  // A full atlas is emptied and the line made again; every other line made earlier is stale now
  // and rebuilds when it is next used.
  if (!built && built.error() == kAtlasFull && reset_allowed) {
    reset_atlas();
    built = fill_quads(line, pixel_size);
  }

  lines.refresh(line);
  share_budget(line);

  return built;
}

std::expected<TextExtent, std::string> FontEngine::measure(std::string_view utf8, float pixel_size,
                                                           std::uint32_t weight) {
  auto line = impl_->line_for(utf8, pixel_size, weight, nullptr);

  if (!line) return std::unexpected(line.error());
  const TextLayout& layout = (*line)->layout;

  return TextExtent{.width = layout.width, .ascent = layout.ascent, .descent = layout.descent};
}

std::expected<const TextLayout*, std::string> FontEngine::shape(std::string_view utf8,
                                                                float pixel_size,
                                                                std::uint32_t weight,
                                                                TextRef* ref) {
  auto line = impl_->line_for(utf8, pixel_size, weight, ref);

  if (!line) return std::unexpected(line.error());

  if (auto made = impl_->ensure_quads(**line, pixel_size); !made) {
    return std::unexpected(made.error());
  }

  // The reset above can move the epoch after the ref was filled.
  if (ref != nullptr) ref->epoch = impl_->epoch;

  return &(*line)->layout;
}

const Layout* FontEngine::layout(std::string_view utf8, const TextStyle& style,
                                 const LineSpec& spec, LayoutRef* ref) {
  return impl_->layouts.layout(utf8, style, spec, ref);
}

const Layout* FontEngine::cached(const LayoutRef& ref, const TextStyle& style,
                                 const LineSpec& spec) {
  return impl_->layouts.cached(ref, style, spec);
}

const Layout* FontEngine::cached(const LayoutRef& ref) { return impl_->layouts.cached(ref); }

PixelSize FontEngine::measure(std::string_view utf8, const TextStyle& style, const LineSpec& spec) {
  if (planted::active(planted::kMeasureReadsLastWidth)) {
    static std::int32_t last_width = kNoWidth;
    LineSpec late = spec;

    late.width_px = std::exchange(last_width, spec.width_px);

    return impl_->layouts.layout(utf8, style, late, nullptr)->size();
  }

  return impl_->layouts.layout(utf8, style, spec, nullptr)->size();
}

TextMeasure FontEngine::measure_lines(std::string_view utf8, const TextStyle& style,
                                      const LineSpec& spec) {
  return impl_->layouts.measure_lines(utf8, style, spec);
}

const TextLayout* FontEngine::cached(const TextRef& ref, float pixel_size) {
  if (ref.id == 0 || ref.epoch != impl_->epoch || ref.size_units != scaled_units(pixel_size)) {
    return nullptr;
  }

  const CachedLine* line = impl_->lines.find(ref.id);

  return line != nullptr && line->quads_epoch == impl_->epoch ? &line->layout : nullptr;
}

FontMetrics FontEngine::metrics(float pixel_size, std::uint32_t weight) const {
  const FT_FaceRec_& face = *nth(impl_->faces, impl_->face_index(weight))->face;

  // The same rounding to 26.6 units that shaping uses, so a line and its metrics agree.
  const float per_unit = static_cast<float>(scaled_units(pixel_size)) / kUnitsPerPixel /
                         static_cast<float>(face.units_per_EM);

  return {
      .ascent = static_cast<float>(face.ascender) * per_unit,
      .descent = -static_cast<float>(face.descender) * per_unit,
      .max_advance = static_cast<float>(face.max_advance_width) * per_unit,
      .ink_left = std::max(0.0F, -static_cast<float>(face.bbox.xMin)) * per_unit,
      .ink_right = std::max(0.0F, static_cast<float>(face.bbox.xMax)) * per_unit,
      .ink_up = std::max(0.0F, static_cast<float>(face.bbox.yMax)) * per_unit,
      .ink_down = std::max(0.0F, -static_cast<float>(face.bbox.yMin)) * per_unit,
  };
}

float FontEngine::line_height(float pixel_size, std::uint32_t weight) const {
  const FT_FaceRec_& face = *nth(impl_->faces, impl_->face_index(weight))->face;
  const float size = static_cast<float>(scaled_units(pixel_size)) / kUnitsPerPixel;
  const auto em = static_cast<float>(face.units_per_EM);
  const float ascent = static_cast<float>(face.ascender) * size / em;
  const float descent = -static_cast<float>(face.descender) * size / em;

  return ascent + descent;
}

void FontEngine::expect_scale(float device_scale) {
  impl_->layouts.paints_as_measured(device_scale == 1);
}

void FontEngine::begin_frame(float device_scale) {
  Impl& impl = *impl_;

  // The first frame sets the scale; a later change empties what was made for the old one.
  if (impl.frame_scale != 0 && impl.frame_scale != device_scale) {
    impl.reset_atlas();
    impl.lines.clear();
    impl.layouts.clear();
  }

  expect_scale(device_scale);
  impl.layouts.begin_frame();
  impl.frame_scale = device_scale;
  impl.frame_epoch = impl.epoch;
  impl.reset_allowed = true;
}

void FontEngine::reset_text() {
  Impl& impl = *impl_;

  impl.reset_atlas();
  impl.lines.clear();
  impl.layouts.clear();
  impl.frame_epoch = impl.epoch;
}

bool FontEngine::atlas_reset_since_frame() const { return impl_->epoch != impl_->frame_epoch; }

void FontEngine::begin_retry() {
  impl_->frame_epoch = impl_->epoch;
  impl_->reset_allowed = false;
}

TextCacheStats FontEngine::cache_stats() const {
  TextCacheStats stats = impl_->lines.stats();

  const LayoutCache& layouts = impl_->layouts.cache();

  stats.hits += impl_->layouts.hits();
  stats.misses += impl_->layouts.shaped();
  stats.evictions += layouts.evictions();
  stats.texts_read = impl_->layouts.texts_read();
  stats.entries += layouts.entries();
  stats.bytes += layouts.bytes();
  stats.budget_bytes = impl_->text_budget;
  stats.atlas_resets = impl_->atlas_resets;

  return stats;
}

void FontEngine::set_cache_budget(std::size_t bytes) {
  impl_->text_budget = bytes;
  impl_->layouts.trim();
}

}  // namespace scx::text
