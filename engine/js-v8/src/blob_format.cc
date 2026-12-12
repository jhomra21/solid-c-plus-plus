#include "blob_format.h"

#include <algorithm>
#include <cstring>
#include <format>

namespace scx::js_v8 {

namespace {

constexpr std::size_t kMagicBytes = 8;
constexpr std::size_t kBuildIdBytes = 48;
constexpr std::size_t kFormatAt = 8;
constexpr std::size_t kAbiAt = 12;
constexpr std::size_t kSourceHashAt = 16;
constexpr std::size_t kPayloadHashAt = 24;
constexpr std::size_t kPayloadSizeAt = 32;
constexpr std::size_t kBuildIdAt = 40;
constexpr std::uint32_t kFormatVersion = 1;
constexpr std::uint64_t kFnvOffset = 14695981039346656037ULL;
constexpr std::uint64_t kFnvPrime = 1099511628211ULL;
constexpr unsigned kByteBits = 8;
constexpr unsigned kMixShift = 29;

std::string_view magic_of(BlobKind kind) {
  return kind == BlobKind::kSnapshot ? std::string_view("SCXSNAP1") : std::string_view("SCXCACH1");
}

std::unexpected<js::Error> refuse(std::string message) {
  return std::unexpected(js::Error{.message = std::move(message)});
}

void put(std::string& out, std::size_t at, std::uint64_t value, std::size_t bytes) {
  for (std::size_t index = 0; index < bytes; ++index) {
    out.at(at + index) = static_cast<char>((value >> (index * kByteBits)) & 0xffU);
  }
}

std::uint64_t get(std::string_view in, std::size_t at, std::size_t bytes) {
  std::uint64_t value = 0;

  for (std::size_t index = 0; index < bytes; ++index) {
    const std::uint64_t byte = static_cast<unsigned char>(in.at(at + index));

    value |= byte << (index * kByteBits);
  }

  return value;
}

std::string build_id_field(std::string_view build_id) {
  std::string field(kBuildIdBytes, '\0');

  std::copy_n(build_id.begin(), std::min(build_id.size(), kBuildIdBytes - 1), field.begin());

  return field;
}

/** The first difference between a file's header and what this binary expects. */
std::string header_mismatch(std::string_view file, const BlobIdentity& expected) {
  if (file.size() < kBlobHeaderBytes) {
    return std::format("the file is {} bytes, shorter than its {}-byte header", file.size(),
                       kBlobHeaderBytes);
  }

  if (file.substr(0, kMagicBytes) != magic_of(expected.kind)) return "the file's magic is wrong";

  if (get(file, kFormatAt, 4) != kFormatVersion) {
    return std::format("unsupported file format {}", get(file, kFormatAt, 4));
  }

  if (file.substr(kBuildIdAt, kBuildIdBytes) != build_id_field(expected.build_id)) {
    const std::string_view written = file.substr(kBuildIdAt, kBuildIdBytes);

    return std::format("made by another build ({}), this binary is {}",
                       std::string(written.substr(0, written.find('\0'))), expected.build_id);
  }

  if (get(file, kAbiAt, 4) != expected.abi) {
    return std::format("made with external reference table {}, this binary has {}",
                       get(file, kAbiAt, 4), expected.abi);
  }

  if (get(file, kSourceHashAt, 8) != expected.source_hash) {
    return "the script changed since the file was made (source hash differs)";
  }

  return "";
}

}  // namespace

std::uint64_t hash_bytes(std::string_view bytes) {
  std::uint64_t hash = kFnvOffset;
  std::size_t at = 0;

  // Eight bytes per step: the payload is a few megabytes and this runs on every launch.
  for (; at + sizeof(std::uint64_t) <= bytes.size(); at += sizeof(std::uint64_t)) {
    std::uint64_t word = 0;

    std::memcpy(&word, bytes.data() + at, sizeof(word));
    hash = (hash ^ word) * kFnvPrime;
    hash ^= hash >> kMixShift;
  }

  for (; at < bytes.size(); ++at) {
    hash = (hash ^ static_cast<unsigned char>(bytes.at(at))) * kFnvPrime;
  }

  return hash ^ bytes.size();
}

std::string pack_blob(const BlobIdentity& identity, std::string_view payload) {
  std::string out(kBlobHeaderBytes, '\0');

  std::ranges::copy(magic_of(identity.kind), out.begin());
  put(out, kFormatAt, kFormatVersion, 4);
  put(out, kAbiAt, identity.abi, 4);
  put(out, kSourceHashAt, identity.source_hash, 8);
  put(out, kPayloadHashAt, hash_bytes(payload), 8);
  put(out, kPayloadSizeAt, payload.size(), 8);
  std::ranges::copy(build_id_field(identity.build_id), out.begin() + kBuildIdAt);

  return out.append(payload);
}

js::Result<std::string_view> unpack_blob(std::string_view file, const BlobIdentity& expected) {
  if (const std::string mismatch = header_mismatch(file, expected); !mismatch.empty()) {
    return refuse(mismatch);
  }

  const std::string_view payload = file.substr(kBlobHeaderBytes);

  if (get(file, kPayloadSizeAt, 8) != payload.size()) {
    return refuse(std::format("the payload is {} bytes, the header says {} (truncated or padded)",
                              payload.size(), get(file, kPayloadSizeAt, 8)));
  }

  if (get(file, kPayloadHashAt, 8) != hash_bytes(payload))
    return refuse("the payload checksum differs");

  return payload;
}

}  // namespace scx::js_v8
