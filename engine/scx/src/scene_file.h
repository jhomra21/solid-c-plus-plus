#pragma once

#include <cstdint>
#include <filesystem>

#include "driver.h"
#include "scx/text/font_engine.h"
#include "scx/tree/paint.h"

namespace scx::detail {

/**
 * The scene file of `--drive`'s `snap` step, what the CPU reference renderer reads: the tree-order
 * instances of one painted frame and the CPU glyph atlas (the format is in tools/ref/README.md).
 * Fails, and leaves nothing at the path, when the file cannot be written or the atlas is not the
 * one the renderer uploaded for the frame.
 */
Outcome write_scene_file(const std::filesystem::path& path, const tree::PaintFrame& frame,
                         const text::AtlasView& atlas, std::uint64_t uploaded_atlas_version);

/** Removes a file left at the path by an earlier step, so that a step that fails leaves none. */
void remove_scene_file(const std::filesystem::path& path);

}  // namespace scx::detail
