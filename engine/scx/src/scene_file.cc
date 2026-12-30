#include "scene_file.h"

#include <array>
#include <bit>
#include <cstddef>
#include <format>
#include <fstream>
#include <ostream>
#include <span>
#include <system_error>

#include "scx/gpu/instance.h"
#include "scx/gpu/renderer.h"

namespace scx::detail {

namespace {

/** The first bytes of the file. tools/ref/scene.ts reads it at these offsets. */
struct SceneHeader {
  std::array<char, 4> magic{'S', 'C', 'X', 'S'};
  std::uint32_t version = 1;
  std::uint32_t width = 0;
  std::uint32_t height = 0;
  std::array<float, 3> clear{};
  float scale = 1;
  std::uint32_t paint_stride = static_cast<std::uint32_t>(gpu::kPaintInstanceStride);
  std::uint32_t glyph_stride = static_cast<std::uint32_t>(gpu::kGlyphInstanceStride);
  std::uint32_t rects = 0;
  std::uint32_t glyphs = 0;
  std::uint32_t runs = 0;
  std::uint32_t atlas_side = 0;
  std::uint64_t atlas_version = 0;
};

// The header and the instances are written as they sit in memory, and the file is little-endian.
static_assert(std::endian::native == std::endian::little);

static_assert(sizeof(SceneHeader) == 64);

static_assert(std::is_trivially_copyable_v<SceneHeader>);

static_assert(offsetof(SceneHeader, version) == 4 && offsetof(SceneHeader, width) == 8 &&
              offsetof(SceneHeader, height) == 12 && offsetof(SceneHeader, clear) == 16 &&
              offsetof(SceneHeader, scale) == 28 && offsetof(SceneHeader, paint_stride) == 32 &&
              offsetof(SceneHeader, glyph_stride) == 36 && offsetof(SceneHeader, rects) == 40 &&
              offsetof(SceneHeader, glyphs) == 44 && offsetof(SceneHeader, runs) == 48 &&
              offsetof(SceneHeader, atlas_side) == 52 &&
              offsetof(SceneHeader, atlas_version) == 56);

void put(std::ostream& out, std::span<const std::byte> bytes) {
  // SAFETY: std::byte is written as chars, which have the same size and alignment.
  out.write(reinterpret_cast<const char*>(bytes.data()),
            static_cast<std::streamsize>(bytes.size()));
}

SceneHeader header_of(const tree::PaintFrame& frame, const text::AtlasView& atlas) {
  const gpu::Scene& scene = frame.order;

  return {
      .width = scene.viewport.width,
      .height = scene.viewport.height,
      .clear = {scene.clear.r, scene.clear.g, scene.clear.b},
      .scale = frame.scale,
      .rects = static_cast<std::uint32_t>(scene.rects.size()),
      .glyphs = static_cast<std::uint32_t>(scene.glyphs.size()),
      .runs = static_cast<std::uint32_t>(scene.runs.size()),
      .atlas_side = atlas.size.width,
      .atlas_version = atlas.version,
  };
}

void put_scene(std::ostream& out, const tree::PaintFrame& frame, const text::AtlasView& atlas) {
  const SceneHeader header = header_of(frame, atlas);

  put(out, std::as_bytes(std::span(&header, 1)));
  put(out, std::as_bytes(std::span(frame.order.rects)));
  put(out, std::as_bytes(std::span(frame.order.glyphs)));

  // Word by word: a DrawRun has padding, whose bytes are not set.
  for (const gpu::DrawRun& run : frame.order.runs) {
    const std::array words{
        static_cast<std::uint32_t>(run.kind),
        run.first,
        run.count,
    };

    put(out, std::as_bytes(std::span(words)));
  }

  put(out, std::as_bytes(atlas.pixels));
}

}  // namespace

Outcome write_scene_file(const std::filesystem::path& path, const tree::PaintFrame& frame,
                         const text::AtlasView& atlas, std::uint64_t uploaded_atlas_version) {
  if (atlas.version != uploaded_atlas_version) {
    return std::unexpected(
        std::format("the glyph atlas is at version {}, the renderer drew the frame with version {}",
                    atlas.version, uploaded_atlas_version));
  }

  // Written beside the path and renamed, so no half-written file is ever at the path.
  std::filesystem::path part = path;

  part += ".part";
  std::ofstream out(part, std::ios::binary);

  put_scene(out, frame, atlas);
  out.close();
  std::error_code error;

  if (out) std::filesystem::rename(part, path, error);

  if (!out || error) {
    std::filesystem::remove(part, error);

    return std::unexpected("cannot write " + path.string());
  }

  return {};
}

void remove_scene_file(const std::filesystem::path& path) {
  std::error_code error;

  // Only a file: an empty folder at the path is not ours to remove.
  if (std::filesystem::is_regular_file(path, error)) std::filesystem::remove(path, error);
}

}  // namespace scx::detail
