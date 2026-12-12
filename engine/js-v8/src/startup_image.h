#pragma once

#include <cstdint>
#include <filesystem>
#include <string>

#include "blob_format.h"
#include "scx/js/runtime.h"

namespace scx::js_v8 {

/** The table of embedder addresses a snapshot may refer to, null-terminated. Empty for now (see
 * snapshot.h, item 2): the snapshot context has no host functions. */
const std::intptr_t* external_references();

/** "<V8 version> <os>-<cpu>", the build a blob belongs to. */
std::string build_id();

/** The identity a blob of `kind` must carry for `script` to be used by this binary. */
BlobIdentity expected_identity(BlobKind kind, std::string_view script);

/** The whole file, or an Error naming the path. */
js::Result<std::string> read_file(const std::filesystem::path& path);

/** Writes through a temporary file and a rename, so a reader never sees half a file. */
js::Result<void> write_file_atomically(const std::filesystem::path& path, std::string_view bytes);

}  // namespace scx::js_v8
