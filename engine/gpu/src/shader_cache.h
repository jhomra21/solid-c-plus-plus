#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace scx::gpu {

/**
 * Dawn's compiled-shader cache on disk (D-41). Dawn hands it opaque keys and values; the cache
 * stores one file per key under a directory named for everything that makes a blob valid (Dawn
 * version, backend, compiler, adapter, driver). It is an optimization and never a dependency: every
 * failure (no directory, unreadable file, bad checksum, full disk) is a miss or a skipped store.
 * Both calls are safe from any thread; Dawn calls them from its own.
 *
 * An entry file is: 8-byte magic, u32 key size, u32 value size, u64 FNV-1a of the value, the key,
 * the value. It is written to a temporary name and renamed over the entry, so a reader sees the old
 * file or the whole new one. A load checks the magic, that the sizes add up to the file's size,
 * that the stored key equals the asked key and the checksum; any failure deletes the file.
 */
class ShaderCache {
 public:
  /**
   * The cache for one blob-compatibility key, or null when caching is off (SCX_SHADER_CACHE=off).
   * The root is SCX_CACHE_DIR, else %LOCALAPPDATA%\scx\cache (~/Library/Caches/scx on macOS).
   * A root that cannot be created gives a cache that always misses.
   */
  static std::unique_ptr<ShaderCache> open(std::string_view key_material);

  /** The entry's size when `value` is empty, else copies it and returns its size. 0 is a miss. */
  std::size_t load(std::span<const std::uint8_t> key, std::span<std::uint8_t> value);
  void store(std::span<const std::uint8_t> key, std::span<const std::uint8_t> value);

  /** "hits=N misses=N stores=N" since the cache was opened, for the startup trace. */
  std::string summary() const;

  /** The directory name under the root: a hash of the key material. */
  const std::string& directory_name() const { return name_; }
  const std::filesystem::path& directory() const { return directory_; }

 private:
  ShaderCache(std::filesystem::path root, std::string name);

  static std::vector<std::uint8_t> read_entry(const std::filesystem::path& file,
                                              std::span<const std::uint8_t> key);
  void prune_old_directories() const;
  std::size_t load_entry(std::span<const std::uint8_t> key, std::span<std::uint8_t> value);

  std::filesystem::path root_;
  std::string name_;
  std::filesystem::path directory_;
  bool writable_ = false;
  std::mutex mutex_;
  /** The last entry a size query read, so the copy that follows needs no second read. */
  std::string memo_file_;
  std::vector<std::uint8_t> memo_value_;
  bool pruned_ = false;
  std::atomic<std::uint32_t> hits_{0};
  std::atomic<std::uint32_t> misses_{0};
  std::atomic<std::uint32_t> stores_{0};
};

}  // namespace scx::gpu
