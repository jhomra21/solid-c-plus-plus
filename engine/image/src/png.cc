#include "scx/image/png.h"

#include <cstddef>
#include <system_error>

#include "stb_image_write.h"

namespace scx::image {

namespace {

constexpr int kChannels = 4;

std::expected<void, std::string> make_parent_directory(const std::filesystem::path& path) {
  if (!path.has_parent_path()) return {};
  std::error_code error;

  std::filesystem::create_directories(path.parent_path(), error);

  if (error) return std::unexpected("write_png: cannot create " + path.parent_path().string());

  return {};
}

}  // namespace

std::expected<void, std::string> write_png(const std::filesystem::path& path, PixelSize size,
                                           std::span<const std::uint8_t> rgba) {
  const std::size_t expected = static_cast<std::size_t>(size.width) * size.height * kChannels;

  if (size.width == 0 || size.height == 0 || rgba.size() != expected) {
    return std::unexpected("write_png: pixel data does not match the size");
  }

  if (auto parent = make_parent_directory(path); !parent) return parent;
  const std::u8string utf8 = path.u8string();
  // SAFETY: stb takes a char* path and reads it as UTF-8 (STBIW_WINDOWS_UTF8); char8_t has the same
  // layout.
  const char* name = reinterpret_cast<const char*>(utf8.c_str());
  const int stride = static_cast<int>(size.width) * kChannels;

  const int ok = stbi_write_png(name, static_cast<int>(size.width), static_cast<int>(size.height),
                                kChannels, rgba.data(), stride);

  if (ok == 0) return std::unexpected("write_png: cannot write " + path.string());

  return {};
}

}  // namespace scx::image
