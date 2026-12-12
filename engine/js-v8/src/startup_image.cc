#include "startup_image.h"

#include <v8.h>

#include <array>
#include <format>
#include <fstream>
#include <iterator>
#include <system_error>

#include "scx/js_v8/snapshot.h"

namespace scx::js_v8 {

namespace {

#ifdef _WIN32
constexpr std::string_view kPlatform = "win-x64";
#elifdef __APPLE__
constexpr std::string_view kPlatform = "mac-arm64";
#else
constexpr std::string_view kPlatform = "other";
#endif

// V8 reads the table until it meets the null entry.
constexpr std::array<std::intptr_t, 1> kReferences{0};

std::unexpected<js::Error> refuse(std::string message) {
  return std::unexpected(js::Error{.message = std::move(message)});
}

}  // namespace

const std::intptr_t* external_references() { return kReferences.data(); }

std::string build_id() {
  return std::format("{} {}{}", ::v8::V8::GetVersion(), kPlatform,
#ifdef V8_COMPRESS_POINTERS
                     " pc"
#else
                     ""
#endif
  );
}

BlobIdentity expected_identity(BlobKind kind, std::string_view script) {
  return {
      .kind = kind,
      .abi = kind == BlobKind::kSnapshot ? kExternalReferenceAbi : 0,
      .source_hash = hash_bytes(script),
      .build_id = build_id(),
  };
}

js::Result<std::string> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return refuse("cannot read " + path.string());

  return std::string(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
}

js::Result<void> write_file_atomically(const std::filesystem::path& path, std::string_view bytes) {
  std::error_code ignored;

  if (path.has_parent_path()) std::filesystem::create_directories(path.parent_path(), ignored);
  std::filesystem::path temporary = path;

  temporary += ".tmp";

  {
    std::ofstream file(temporary, std::ios::binary);

    file.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));

    if (!file) return refuse("cannot write " + temporary.string());
  }

  std::error_code renamed;

  std::filesystem::rename(temporary, path, renamed);

  if (renamed) return refuse("cannot move " + temporary.string() + " to " + path.string());

  return {};
}

}  // namespace scx::js_v8
