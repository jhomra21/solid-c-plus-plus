#include "scx/text/font_engine.h"

#include <ft2build.h>
#include FT_FREETYPE_H

#include <hb.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <map>
#include <tuple>
#include <utility>

#include "atlas.h"
#include "scx/core/nth.h"

namespace scx::text {

namespace {

/** FreeType and HarfBuzz both count in 26.6 fixed point here: 64 units per pixel. */
constexpr float kUnitsPerPixel = 64.0F;

struct FtLibraryDeleter {
  void operator()(FT_LibraryRec_* library) const { FT_Done_FreeType(library); }
};

struct FtFaceDeleter {
  void operator()(FT_FaceRec_* face) const { FT_Done_Face(face); }
};

struct HbBlobDeleter {
  void operator()(hb_blob_t* blob) const { hb_blob_destroy(blob); }
};

struct HbFaceDeleter {
  void operator()(hb_face_t* face) const { hb_face_destroy(face); }
};

struct HbFontDeleter {
  void operator()(hb_font_t* font) const { hb_font_destroy(font); }
};

struct HbBufferDeleter {
  void operator()(hb_buffer_t* buffer) const { hb_buffer_destroy(buffer); }
};

struct CachedGlyph {
  Rect rect;
  Rect uv;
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

std::uint32_t scaled_units(float pixel_size) {
  return static_cast<std::uint32_t>(std::lround(pixel_size * kUnitsPerPixel));
}

std::uint32_t weight_distance(std::uint32_t a, std::uint32_t b) { return a > b ? a - b : b - a; }

/** One font file: its bytes, the FreeType face over them and the HarfBuzz font. */
struct Face {
  std::uint32_t weight = 400;
  std::vector<std::uint8_t> bytes;
  std::unique_ptr<FT_FaceRec_, FtFaceDeleter> face;
  std::unique_ptr<hb_blob_t, HbBlobDeleter> blob;
  std::unique_ptr<hb_face_t, HbFaceDeleter> hb_face;
  std::unique_ptr<hb_font_t, HbFontDeleter> hb_font;
};

}  // namespace

struct FontEngine::Impl {
  explicit Impl(std::uint32_t atlas_side) : atlas(atlas_side), atlas_side(atlas_side) {}

  std::unique_ptr<FT_LibraryRec_, FtLibraryDeleter> library;
  std::vector<std::unique_ptr<Face>> faces;
  Atlas atlas;
  std::uint32_t atlas_side;
  std::map<GlyphKey, CachedGlyph> glyphs;

  std::expected<void, std::string> add_face(const FontFile& file);
  std::size_t face_index(std::uint32_t weight) const;
  std::expected<void, std::string> set_size(std::size_t index, float pixel_size) const;
  std::expected<CachedGlyph, std::string> glyph(std::size_t index, std::uint32_t id,
                                                float pixel_size);
  std::expected<CachedGlyph, std::string> rasterize(std::size_t index, std::uint32_t id);
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> shape_buffer(std::size_t index,
                                                             std::string_view utf8) const;
};

std::expected<void, std::string> FontEngine::Impl::add_face(const FontFile& file) {
  auto bytes = read_file(file.path);

  if (!bytes) return std::unexpected(bytes.error());

  if (!library) {
    FT_Library raw_library = nullptr;

    if (FT_Init_FreeType(&raw_library) != 0) return std::unexpected("FT_Init_FreeType failed");
    library.reset(raw_library);
  }

  auto made = std::make_unique<Face>();

  made->weight = file.weight;
  made->bytes = std::move(*bytes);
  FT_Face raw_face = nullptr;

  if (FT_New_Memory_Face(library.get(), made->bytes.data(),
                         static_cast<FT_Long>(made->bytes.size()), 0, &raw_face) != 0) {
    return std::unexpected("FreeType cannot parse the font " + file.path.string());
  }

  made->face.reset(raw_face);
  // SAFETY: HarfBuzz reads the font through a const char* view of the same bytes; it never writes.
  made->blob.reset(hb_blob_create(reinterpret_cast<const char*>(made->bytes.data()),
                                  static_cast<unsigned int>(made->bytes.size()),
                                  HB_MEMORY_MODE_READONLY, nullptr, nullptr));
  made->hb_face.reset(hb_face_create(made->blob.get(), 0));
  made->hb_font.reset(hb_font_create(made->hb_face.get()));
  faces.push_back(std::move(made));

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

std::expected<void, std::string> FontEngine::Impl::set_size(std::size_t index,
                                                            float pixel_size) const {
  const Face& target = *nth(faces, index);
  const auto size = static_cast<FT_F26Dot6>(scaled_units(pixel_size));

  if (FT_Set_Char_Size(target.face.get(), 0, size, 72, 72) != 0) {
    return std::unexpected("FT_Set_Char_Size failed");
  }

  const int scale = static_cast<int>(scaled_units(pixel_size));

  hb_font_set_scale(target.hb_font.get(), scale, scale);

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

  if (!placed) return std::unexpected("glyph atlas is full");
  const auto side = static_cast<float>(atlas_side);
  const auto width = static_cast<float>(bitmap.width);
  const auto height = static_cast<float>(bitmap.rows);

  return CachedGlyph{
      .rect =
          {
              .x = static_cast<float>(slot->bitmap_left),
              .y = -static_cast<float>(slot->bitmap_top),
              .width = width,
              .height = height,
          },
      .uv =
          {
              .x = static_cast<float>(placed->x) / side,
              .y = static_cast<float>(placed->y) / side,
              .width = width / side,
              .height = height / side,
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

  if (atlas_side == 0) return std::unexpected("the glyph atlas needs a positive size");
  auto impl = std::make_unique<Impl>(atlas_side);

  for (const FontFile& file : files) {
    if (auto done = impl->add_face(file); !done) return std::unexpected(done.error());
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

std::unique_ptr<hb_buffer_t, HbBufferDeleter> FontEngine::Impl::shape_buffer(
    std::size_t index, std::string_view utf8) const {
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> buffer(hb_buffer_create());

  hb_buffer_add_utf8(buffer.get(), utf8.data(), static_cast<int>(utf8.size()), 0,
                     static_cast<int>(utf8.size()));
  hb_buffer_set_direction(buffer.get(), HB_DIRECTION_LTR);
  hb_buffer_set_script(buffer.get(), HB_SCRIPT_LATIN);
  hb_buffer_set_language(buffer.get(), hb_language_from_string("en", -1));
  hb_shape(nth(faces, index)->hb_font.get(), buffer.get(), nullptr, 0);

  return buffer;
}

std::expected<TextExtent, std::string> FontEngine::measure(std::string_view utf8, float pixel_size,
                                                           std::uint32_t weight) {
  const std::size_t index = impl_->face_index(weight);

  if (auto sized = impl_->set_size(index, pixel_size); !sized)
    return std::unexpected(sized.error());
  const auto buffer = impl_->shape_buffer(index, utf8);
  unsigned int count = 0;
  const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer.get(), &count);
  const FT_FaceRec_& face = *nth(impl_->faces, index)->face;
  const auto em = static_cast<float>(face.units_per_EM);

  TextExtent extent{
      .ascent = static_cast<float>(face.ascender) * pixel_size / em,
      .descent = -static_cast<float>(face.descender) * pixel_size / em,
  };

  for (unsigned int index_in_run = 0; index_in_run < count; ++index_in_run) {
    extent.width += static_cast<float>(positions[index_in_run].x_advance) / kUnitsPerPixel;
  }

  return extent;
}

std::expected<TextLayout, std::string> FontEngine::shape(std::string_view utf8, float pixel_size,
                                                         std::uint32_t weight) {
  const std::size_t index = impl_->face_index(weight);

  if (auto sized = impl_->set_size(index, pixel_size); !sized)
    return std::unexpected(sized.error());
  const auto buffer = impl_->shape_buffer(index, utf8);
  unsigned int count = 0;
  const hb_glyph_info_t* infos = hb_buffer_get_glyph_infos(buffer.get(), &count);
  const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer.get(), &count);
  const FT_FaceRec_& face = *nth(impl_->faces, index)->face;
  const auto em = static_cast<float>(face.units_per_EM);

  TextLayout layout{
      .ascent = static_cast<float>(face.ascender) * pixel_size / em,
      .descent = -static_cast<float>(face.descender) * pixel_size / em,
  };

  float pen = 0;

  for (unsigned int position = 0; position < count; ++position) {
    auto glyph = impl_->glyph(index, infos[position].codepoint, pixel_size);

    if (!glyph) return std::unexpected(glyph.error());

    // Whole-pixel pen positions: the atlas bitmaps are rendered with no sub-pixel offset.
    const float x =
        std::round(pen + (static_cast<float>(positions[position].x_offset) / kUnitsPerPixel));

    const float y = -std::round(static_cast<float>(positions[position].y_offset) / kUnitsPerPixel);

    if (glyph->visible) {
      Rect rect = glyph->rect;

      rect.x += x;
      rect.y += y;
      layout.glyphs.push_back({.rect = rect, .uv = glyph->uv});
    }

    pen += static_cast<float>(positions[position].x_advance) / kUnitsPerPixel;
  }

  layout.width = pen;

  return layout;
}

}  // namespace scx::text
