#include "scx/text/font_engine.h"

#include <ft2build.h>
#include FT_FREETYPE_H

#include <hb.h>

#include <cmath>
#include <fstream>
#include <iterator>
#include <map>
#include <utility>

#include "atlas.h"

namespace scx::text {

namespace {

constexpr std::uint32_t kAtlasSide = 1024;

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

using GlyphKey = std::pair<std::uint32_t, std::uint32_t>;

std::expected<std::vector<std::uint8_t>, std::string> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::unexpected("cannot open font " + path.string());

  return std::vector<std::uint8_t>(std::istreambuf_iterator<char>(file),
                                   std::istreambuf_iterator<char>());
}

std::uint32_t scaled_units(float pixel_size) {
  return static_cast<std::uint32_t>(std::lround(pixel_size * kUnitsPerPixel));
}

}  // namespace

struct FontEngine::Impl {
  std::vector<std::uint8_t> bytes;
  std::unique_ptr<FT_LibraryRec_, FtLibraryDeleter> library;
  std::unique_ptr<FT_FaceRec_, FtFaceDeleter> face;
  std::unique_ptr<hb_blob_t, HbBlobDeleter> blob;
  std::unique_ptr<hb_face_t, HbFaceDeleter> hb_face;
  std::unique_ptr<hb_font_t, HbFontDeleter> hb_font;
  Atlas atlas{kAtlasSide};
  std::map<GlyphKey, CachedGlyph> glyphs;

  std::expected<void, std::string> init(std::vector<std::uint8_t> font_bytes);
  std::expected<void, std::string> set_size(float pixel_size) const;
  std::expected<CachedGlyph, std::string> glyph(std::uint32_t id, float pixel_size);
  std::expected<CachedGlyph, std::string> rasterize(std::uint32_t id);
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> shape_buffer(std::string_view utf8) const;
};

std::expected<void, std::string> FontEngine::Impl::init(std::vector<std::uint8_t> font_bytes) {
  bytes = std::move(font_bytes);
  FT_Library raw_library = nullptr;

  if (FT_Init_FreeType(&raw_library) != 0) return std::unexpected("FT_Init_FreeType failed");
  library.reset(raw_library);
  FT_Face raw_face = nullptr;

  if (FT_New_Memory_Face(raw_library, bytes.data(), static_cast<FT_Long>(bytes.size()), 0,
                         &raw_face) != 0) {
    return std::unexpected("FreeType cannot parse the font");
  }

  face.reset(raw_face);
  // SAFETY: HarfBuzz reads the font through a const char* view of the same bytes; it never writes.
  blob.reset(hb_blob_create(reinterpret_cast<const char*>(bytes.data()),
                            static_cast<unsigned int>(bytes.size()), HB_MEMORY_MODE_READONLY,
                            nullptr, nullptr));
  hb_face.reset(hb_face_create(blob.get(), 0));
  hb_font.reset(hb_font_create(hb_face.get()));

  return {};
}

std::expected<void, std::string> FontEngine::Impl::set_size(float pixel_size) const {
  const auto size = static_cast<FT_F26Dot6>(scaled_units(pixel_size));

  if (FT_Set_Char_Size(face.get(), 0, size, 72, 72) != 0) {
    return std::unexpected("FT_Set_Char_Size failed");
  }

  const int scale = static_cast<int>(scaled_units(pixel_size));

  hb_font_set_scale(hb_font.get(), scale, scale);

  return {};
}

std::expected<CachedGlyph, std::string> FontEngine::Impl::rasterize(std::uint32_t id) {
  if (FT_Load_Glyph(face.get(), id, FT_LOAD_RENDER | FT_LOAD_NO_HINTING) != 0) {
    return std::unexpected("FT_Load_Glyph failed");
  }

  const auto* slot = face->glyph;
  const FT_Bitmap& bitmap = slot->bitmap;

  if (bitmap.width == 0 || bitmap.rows == 0) return CachedGlyph{};
  const std::size_t length = static_cast<std::size_t>(bitmap.pitch) * bitmap.rows;

  const auto placed = atlas.add(bitmap.width, bitmap.rows, static_cast<std::uint32_t>(bitmap.pitch),
                                std::span<const std::uint8_t>(bitmap.buffer, length));

  if (!placed) return std::unexpected("glyph atlas is full");
  const auto side = static_cast<float>(kAtlasSide);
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

std::expected<CachedGlyph, std::string> FontEngine::Impl::glyph(std::uint32_t id,
                                                                float pixel_size) {
  const GlyphKey key{id, scaled_units(pixel_size)};
  const auto found = glyphs.find(key);

  if (found != glyphs.end()) return found->second;
  auto made = rasterize(id);

  if (made) glyphs.emplace(key, *made);

  return made;
}

FontEngine::FontEngine(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

FontEngine::FontEngine(FontEngine&&) noexcept = default;

FontEngine& FontEngine::operator=(FontEngine&&) noexcept = default;

FontEngine::~FontEngine() = default;

std::expected<FontEngine, std::string> FontEngine::load(const std::filesystem::path& font_file) {
  auto bytes = read_file(font_file);

  if (!bytes) return std::unexpected(bytes.error());
  auto impl = std::make_unique<Impl>();

  if (auto done = impl->init(std::move(*bytes)); !done) return std::unexpected(done.error());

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
    std::string_view utf8) const {
  std::unique_ptr<hb_buffer_t, HbBufferDeleter> buffer(hb_buffer_create());

  hb_buffer_add_utf8(buffer.get(), utf8.data(), static_cast<int>(utf8.size()), 0,
                     static_cast<int>(utf8.size()));
  hb_buffer_set_direction(buffer.get(), HB_DIRECTION_LTR);
  hb_buffer_set_script(buffer.get(), HB_SCRIPT_LATIN);
  hb_buffer_set_language(buffer.get(), hb_language_from_string("en", -1));
  hb_shape(hb_font.get(), buffer.get(), nullptr, 0);

  return buffer;
}

std::expected<TextExtent, std::string> FontEngine::measure(std::string_view utf8,
                                                           float pixel_size) {
  if (auto sized = impl_->set_size(pixel_size); !sized) return std::unexpected(sized.error());
  const auto buffer = impl_->shape_buffer(utf8);
  unsigned int count = 0;
  const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer.get(), &count);
  const FT_FaceRec_& face = *impl_->face;
  const auto em = static_cast<float>(face.units_per_EM);

  TextExtent extent{
      .ascent = static_cast<float>(face.ascender) * pixel_size / em,
      .descent = -static_cast<float>(face.descender) * pixel_size / em,
  };

  for (unsigned int index = 0; index < count; ++index) {
    extent.width += static_cast<float>(positions[index].x_advance) / kUnitsPerPixel;
  }

  return extent;
}

std::expected<TextLayout, std::string> FontEngine::shape(std::string_view utf8, float pixel_size) {
  if (auto sized = impl_->set_size(pixel_size); !sized) return std::unexpected(sized.error());
  const auto buffer = impl_->shape_buffer(utf8);
  unsigned int count = 0;
  const hb_glyph_info_t* infos = hb_buffer_get_glyph_infos(buffer.get(), &count);
  const hb_glyph_position_t* positions = hb_buffer_get_glyph_positions(buffer.get(), &count);
  const FT_FaceRec_& face = *impl_->face;
  const auto em = static_cast<float>(face.units_per_EM);

  TextLayout layout{
      .ascent = static_cast<float>(face.ascender) * pixel_size / em,
      .descent = -static_cast<float>(face.descender) * pixel_size / em,
  };

  float pen = 0;

  for (unsigned int index = 0; index < count; ++index) {
    auto glyph = impl_->glyph(infos[index].codepoint, pixel_size);

    if (!glyph) return std::unexpected(glyph.error());

    // Whole-pixel pen positions: the atlas bitmaps are rendered with no sub-pixel offset.
    const float x =
        std::round(pen + (static_cast<float>(positions[index].x_offset) / kUnitsPerPixel));

    const float y = -std::round(static_cast<float>(positions[index].y_offset) / kUnitsPerPixel);

    if (glyph->visible) {
      Rect rect = glyph->rect;

      rect.x += x;
      rect.y += y;
      layout.glyphs.push_back({.rect = rect, .uv = glyph->uv});
    }

    pen += static_cast<float>(positions[index].x_advance) / kUnitsPerPixel;
  }

  layout.width = pen;

  return layout;
}

}  // namespace scx::text
