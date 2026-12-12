#pragma once

#include <cstddef>
#include <filesystem>
#include <string>

#include "scx/js/runtime.h"

/**
 * Startup images for the V8 backend (D-46): a heap snapshot of the shared runtime script (Solid and
 * the renderer, packages/solid/src/runtime-entry.ts), or a code cache of it. scx-js-snapshot builds
 * them with these functions; V8Runtime restores them (v8_runtime.cc). The image is built in-tree
 * from the same v8_monolith the app links, after the runtime script is bundled.
 *
 * Ways this can fail, written before the code (D-18). Each has a case in tools/e2e/snapshot.test.ts
 * that runs the real executables; the case name is in brackets.
 *
 *  1. The blob was made by another V8 build (a different version, flags or platform). V8 checks a
 *     version hash when it deserializes and aborts the process on a mismatch, so a file is first
 *     checked against our own header: V8 version and platform, the pointer-compression setting.
 *     A mismatch is refused before V8 sees the blob, a warning names both builds, and the runtime
 *     starts without it. Same version with different GN flags is not detectable from outside V8:
 *     V8's own flag-hash check is the only guard, and it aborts. [blob-other-build]
 *  2. The external references differ. A snapshot stores the addresses of embedder functions as
 *     indexes into the table given to the creator, and V8 needs the same table, in the same order,
 *     to read it back; a reordered table calls the wrong function. The table's layout has a number
 *     in the header (kExternalReferenceAbi) that changes whenever the table does, and a file with
 *     another number is refused. [external-reference-abi]
 *  3. A host function sits in the context being snapshotted but is missing from the table. V8
 * aborts while serializing. The creator therefore writes its output to a temporary file and renames
 * it at the end, so an abort leaves no blob (and an older blob at that path is not touched). The
 *     runtime script is run with no host functions at all, so the case cannot arise from it.
 *     [unregistered-reference]
 *  4. An ArrayBuffer over native memory is captured. V8 does not refuse it: it copies the bytes
 * into the blob, and the restored buffer is an ordinary buffer that no longer aliases the engine's
 *     memory, so JS would write into a copy the engine never reads. The probe shows this on the
 * real V8. Host buffers are created only after restoring (HostBridge::buffers), and the snapshot
 *     context has no host object to take them from. [native-buffer-copied]
 *  5. The runtime script touches the host while it is being snapshotted (calls __scx_host, reads
 *     scxLaunch) or leaves a host-owned global behind (scxApp, __scx_frame, __scx_host, scxLaunch,
 *     queueMicrotask). The script throws or the global is found after it ran; the creator reports
 * it and writes no blob, because a restored context would carry a stale copy the host then
 *     overwrites or never sees. [host-global-in-snapshot]
 *  6. State that must be rebuilt after restoring is baked in: launch options (scxLaunch), the op
 *     buffers, the frame hook, console and queueMicrotask. All of it is installed by the Session
 *     after the runtime is restored, exactly as without a snapshot, and the app script (which reads
 *     scxLaunch and renders) runs after that. Two launches with different options from one blob
 *     must differ the way two plain launches do. [globals-rebuilt]
 *  7. The runtime script changed after the blob was made. The header holds a hash of the script
 *     text; the host hashes the script it is about to use and refuses a blob with another hash, so
 *     a rebuild of the bundle with a stale blob left over runs the new script. [stale-blob]
 *  8. The blob is missing. The runtime starts without it, silently (it is a normal state before the
 *     first build), and the startup trace says which path it took. [blob-missing]
 *  9. The blob is corrupt: empty, garbage, truncated, or a flipped byte. The header, size and a
 *     checksum of the payload are checked before V8 sees it; the runtime starts without it and
 *     prints one warning line. The picture and the tree are the same as without a snapshot.
 *     [blob-corrupt]
 * 10. The payload is damaged and the file's own checksum was recomputed to match (a bad writer, not
 *     a bad disk). Only V8 can notice; StartupData::IsValid() is asked before the blob is used.
 *     [blob-v8-rejects]
 * 11. A code cache is used for a script other than the one it was made from. V8's own check
 * compares only the source length, so a script edited in place passes it and runs stale bytecode.
 * The cache's header holds a hash of the full text. [code-cache-stale]
 * 12. The code cache is corrupt, or V8 refuses it. Same as 9: a warning, the script is compiled
 * from source. [code-cache-corrupt]
 * 13. Snapshot, code cache and plain evaluation differ in what they produce. All three must give
 * the same tree and the same pixels for every Solid example, and a second launch from the same blob
 *     must not see the first one's state. [startup-parity]
 */
namespace scx::js_v8 {

/** Bumped whenever the external-reference table changes in layout or order. */
inline constexpr std::uint32_t kExternalReferenceAbi = 1;

/** Test hooks of the snapshot tool: they add something unsafe to the context before it is saved. */
enum class SnapshotProbe : std::uint8_t { kNone, kUnregisteredReference, kNativeBuffer };

struct SnapshotRequest {
  std::filesystem::path script;
  std::filesystem::path out;
  /** Compile every function before saving, so the blob holds bytecode and the app compiles none. */
  bool eager = true;
  SnapshotProbe probe = SnapshotProbe::kNone;
};

struct SnapshotReport {
  std::size_t file_bytes = 0;
  std::size_t payload_bytes = 0;
  double eval_ms = 0;
  double create_ms = 0;
  /** For kNativeBuffer: what the restored buffer turned out to be. */
  bool probe_aliased = false;
  bool probe_copied = false;
};

/** Evaluates the script in a fresh context and writes the snapshot file. */
js::Result<SnapshotReport> build_snapshot(const SnapshotRequest& request);

/** Compiles the script, with every function, and writes its code cache file. */
js::Result<SnapshotReport> build_code_cache(const std::filesystem::path& script,
                                            const std::filesystem::path& out);

}  // namespace scx::js_v8
