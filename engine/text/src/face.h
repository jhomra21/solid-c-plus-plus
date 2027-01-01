#pragma once

#include <ft2build.h>
#include FT_FREETYPE_H

#include <hb.h>

#include <cstdint>
#include <memory>
#include <span>
#include <vector>

namespace scx::text {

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

/** One font file: its bytes, the FreeType face over them and the HarfBuzz font. */
struct Face {
  std::uint32_t weight = 400;
  /** The 26.6 size last given to FreeType and HarfBuzz for this face; 0 means none yet. */
  std::uint32_t sized_units = 0;
  /** It has color glyphs, so emoji try it first. */
  bool emoji = false;
  std::vector<std::uint8_t> bytes;
  std::unique_ptr<FT_FaceRec_, FtFaceDeleter> face;
  std::unique_ptr<hb_blob_t, HbBlobDeleter> blob;
  std::unique_ptr<hb_face_t, HbFaceDeleter> hb_face;
  std::unique_ptr<hb_font_t, HbFontDeleter> hb_font;
};

/** The faces a text may use: the one nearest to its weight, then the others in load order. */
struct FaceChain {
  std::span<const std::unique_ptr<Face>> faces;
  std::uint32_t primary = 0;
};

/** The HarfBuzz font of a face, at a size in 26.6 units. */
hb_font_t* font_at(Face& face, std::int32_t size_units);

}  // namespace scx::text