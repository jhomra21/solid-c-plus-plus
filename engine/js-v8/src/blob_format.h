#pragma once

#include <cstdint>
#include <string>
#include <string_view>

#include "scx/js/runtime.h"

namespace scx::js_v8 {

/**
 * The file around a V8 startup snapshot or code cache. V8 checks its own data, but not enough to
 * rely on: a snapshot from another V8 build aborts the process, and a code cache is accepted for
 * any source of the same length. This header lets us refuse a bad file before V8 sees it, and say
 * why.
 *
 *   0   magic        8 bytes: "SCXSNAP1" (snapshot) or "SCXCACH1" (code cache)
 *   8   format       u32, little endian: 1
 *   12  abi          u32: which external-reference table the snapshot was made with (0 for a cache)
 *   16  source_hash  u64: 64-bit hash of the script text the file was made from
 *   24  payload_hash u64: 64-bit hash of the payload
 *   32  payload_size u64
 *   40  build_id     48 bytes, zero padded: V8 version and platform of the writer
 *   88  payload
 */
enum class BlobKind : std::uint8_t { kSnapshot, kCodeCache };

struct BlobIdentity {
  BlobKind kind = BlobKind::kSnapshot;
  std::uint32_t abi = 0;
  std::uint64_t source_hash = 0;
  std::string build_id;
};

inline constexpr std::size_t kBlobHeaderBytes = 88;

/** A 64-bit hash that reads eight bytes at a time. Not cryptographic: it catches damage, not
 * attack. */
std::uint64_t hash_bytes(std::string_view bytes);

/** The header followed by the payload. */
std::string pack_blob(const BlobIdentity& identity, std::string_view payload);

/**
 * The payload of `file`, when its header says it was made for exactly `expected`. Otherwise an
 * Error whose message names the first thing that differs. It never reads past the end of `file`.
 */
js::Result<std::string_view> unpack_blob(std::string_view file, const BlobIdentity& expected);

}  // namespace scx::js_v8
