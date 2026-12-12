#include "shader_cache.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <format>
#include <fstream>
#include <ranges>
#include <system_error>
#include <thread>
#include <utility>

#ifdef _WIN32
#include <process.h>
#else
#include <unistd.h>
#endif

namespace scx::gpu {

namespace {

constexpr std::array<char, 8> kMagic{'S', 'C', 'X', 'S', 'C', '0', '1', '\0'};
constexpr std::size_t kHeaderBytes = 24;
constexpr std::size_t kKeptDirectories = 4;

namespace fs = std::filesystem;

std::uint64_t fnv1a(std::span<const std::uint8_t> bytes) {
  std::uint64_t hash = 14695981039346656037ULL;

  for (const std::uint8_t byte : bytes) {
    hash ^= byte;
    hash *= 1099511628211ULL;
  }

  return hash;
}

std::string_view environment(const char* name) {
  const char* value = std::getenv(name);

  return value == nullptr ? std::string_view() : std::string_view(value);
}

fs::path default_root() {
  if (const std::string_view named = environment("SCX_CACHE_DIR"); !named.empty()) {
    return {std::string(named)};
  }

#ifdef _WIN32
  if (const std::string_view local = environment("LOCALAPPDATA"); !local.empty()) {
    return fs::path(local) / "scx" / "cache";
  }
#elifdef __APPLE__
  if (const std::string_view home = environment("HOME"); !home.empty()) {
    return fs::path(home) / "Library" / "Caches" / "scx";
  }
#endif

  return {};
}

std::uint32_t process_id() {
#ifdef _WIN32
  return static_cast<std::uint32_t>(_getpid());
#else
  return static_cast<std::uint32_t>(getpid());
#endif
}

void put_u32(std::vector<std::uint8_t>& out, std::uint32_t value) {
  for (unsigned shift = 0U; shift < 32U; shift += 8U)
    out.push_back(static_cast<std::uint8_t>(value >> shift));
}

void put_u64(std::vector<std::uint8_t>& out, std::uint64_t value) {
  for (unsigned shift = 0U; shift < 64U; shift += 8U)
    out.push_back(static_cast<std::uint8_t>(value >> shift));
}

std::uint64_t get_le(const std::uint8_t* bytes, std::size_t count) {
  std::uint64_t value = 0;

  for (std::size_t index = count; index-- > 0;) {
    value = (value << 8U) | static_cast<std::uint64_t>(bytes[index]);
  }

  return value;
}

}  // namespace

ShaderCache::ShaderCache(fs::path root, std::string name)
    : root_(std::move(root)), name_(std::move(name)), directory_(root_ / name_) {
  std::error_code ignored;

  fs::create_directories(directory_, ignored);
  writable_ = !ignored && fs::is_directory(directory_, ignored);
}

std::unique_ptr<ShaderCache> ShaderCache::open(std::string_view key_material) {
  if (environment("SCX_SHADER_CACHE") == "off") return nullptr;
  fs::path root = default_root();

  if (root.empty()) return nullptr;
  const auto bytes = std::as_bytes(std::span(key_material));
  std::vector<std::uint8_t> raw(bytes.size());

  std::memcpy(raw.data(), bytes.data(), bytes.size());

  auto cache = std::unique_ptr<ShaderCache>(
      new ShaderCache(std::move(root), std::format("{:016x}", fnv1a(raw))));

  if (cache->writable_) {
    // The key material is kept beside the entries, so a person can see what a directory is for.
    std::ofstream(cache->directory_ / "key.txt") << key_material;
  }

  return cache;
}

std::vector<std::uint8_t> ShaderCache::read_entry(const fs::path& file,
                                                  std::span<const std::uint8_t> key) {
  std::ifstream stream(file, std::ios::binary);

  if (!stream) return {};
  stream.seekg(0, std::ios::end);
  const std::streamoff end = stream.tellg();

  if (end < 0 || std::cmp_less(end, kHeaderBytes)) return {};
  const auto size = static_cast<std::uintmax_t>(end);
  std::vector<std::uint8_t> bytes(static_cast<std::size_t>(size));

  stream.seekg(0, std::ios::beg);

  // SAFETY: istream::read takes char*; the vector's bytes are the destination and are only filled.
  if (!stream.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(size))) {
    return {};
  }

  const std::uint64_t key_size = get_le(bytes.data() + 8, 4);
  const std::uint64_t value_size = get_le(bytes.data() + 12, 4);
  const std::uint64_t checksum = get_le(bytes.data() + 16, 8);
  const bool magic_ok = std::equal(kMagic.begin(), kMagic.end(), bytes.begin());

  if (!magic_ok || kHeaderBytes + key_size + value_size != size || key_size != key.size()) {
    return {};
  }

  const auto stored_key = std::span(bytes).subspan(kHeaderBytes, key.size());
  const auto value = std::span(bytes).subspan(kHeaderBytes + key.size(), value_size);

  if (!std::ranges::equal(stored_key, key) || fnv1a(value) != checksum) return {};

  return {value.begin(), value.end()};
}

std::string ShaderCache::summary() const {
  return std::format("hits={} misses={} stores={}", hits_.load(), misses_.load(), stores_.load());
}

std::size_t ShaderCache::load(std::span<const std::uint8_t> key, std::span<std::uint8_t> value) {
  const std::size_t found = load_entry(key, value);

  // A size query is followed by a copy; only the query counts, so one lookup is one count.
  if (!value.empty()) return found;
  (found == 0 ? misses_ : hits_).fetch_add(1);

  return found;
}

std::size_t ShaderCache::load_entry(std::span<const std::uint8_t> key,
                                    std::span<std::uint8_t> value) {
  const std::string file_name = std::format("{:016x}.bin", fnv1a(key));
  const std::scoped_lock lock(mutex_);

  if (memo_file_ != file_name) {
    const fs::path file = directory_ / file_name;
    std::error_code error;

    if (!fs::exists(file, error)) return 0;
    memo_value_ = read_entry(file, key);
    memo_file_ = file_name;

    if (memo_value_.empty()) {
      // A bad file would be read, rejected and recompiled on every launch: remove it now.
      fs::remove(file, error);
      memo_file_.clear();

      return 0;
    }
  }

  const std::size_t size = memo_value_.size();

  if (value.empty()) return size;

  if (value.size() < size) return 0;
  std::ranges::copy(memo_value_, value.begin());
  memo_file_.clear();
  memo_value_.clear();

  return size;
}

void ShaderCache::prune_old_directories() const {
  std::error_code error;
  std::vector<std::pair<fs::file_time_type, fs::path>> found;

  for (const auto& entry : fs::directory_iterator(root_, error)) {
    if (entry.is_directory(error) && entry.path() != directory_) {
      found.emplace_back(entry.last_write_time(error), entry.path());
    }
  }

  std::ranges::sort(found, std::greater<>());

  for (const auto& old : found | std::views::drop(kKeptDirectories - 1)) {
    fs::remove_all(old.second, error);
  }
}

void ShaderCache::store(std::span<const std::uint8_t> key, std::span<const std::uint8_t> value) {
  if (!writable_ || value.empty() || key.size() > UINT32_MAX || value.size() > UINT32_MAX) return;
  std::vector<std::uint8_t> file_bytes(kMagic.begin(), kMagic.end());

  file_bytes.reserve(kHeaderBytes + key.size() + value.size());
  put_u32(file_bytes, static_cast<std::uint32_t>(key.size()));
  put_u32(file_bytes, static_cast<std::uint32_t>(value.size()));
  put_u64(file_bytes, fnv1a(value));
  file_bytes.insert(file_bytes.end(), key.begin(), key.end());
  file_bytes.insert(file_bytes.end(), value.begin(), value.end());

  static std::atomic<std::uint32_t> counter{0};
  const fs::path target = directory_ / std::format("{:016x}.bin", fnv1a(key));

  const fs::path temporary =
      directory_ / std::format("{:016x}.{}.{}.tmp", fnv1a(key), process_id(), counter.fetch_add(1));

  {
    std::ofstream stream(temporary, std::ios::binary);

    // SAFETY: ostream::write takes const char*; the vector's bytes are only read.
    stream.write(reinterpret_cast<const char*>(file_bytes.data()),
                 static_cast<std::streamsize>(file_bytes.size()));

    if (!stream.flush()) {
      stream.close();
      std::error_code ignored;

      fs::remove(temporary, ignored);

      return;
    }
  }

  std::error_code error;

  fs::rename(temporary, target, error);

  if (error) {
    fs::remove(temporary, error);

    return;
  }

  stores_.fetch_add(1);
  const std::scoped_lock lock(mutex_);

  if (!std::exchange(pruned_, true)) prune_old_directories();
}

}  // namespace scx::gpu
