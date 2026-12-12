/**
 * The startup image file of the V8 backend (engine/js-v8/src/blob_format.h), read and written from
 * the tests, so a case can damage a file the way a real failure would: change one header field, or
 * change the payload and fix the checksum up so that only V8 can notice.
 */

export const HEADER_BYTES = 88;

const MASK = (1n << 64n) - 1n;
const OFFSET = 14695981039346656037n;
const PRIME = 1099511628211n;
const FORMAT_AT = 8;
const ABI_AT = 12;
const SOURCE_HASH_AT = 16;
const PAYLOAD_HASH_AT = 24;
const BUILD_ID_AT = 40;
const BUILD_ID_BYTES = 48;
const WORD = 8;
const MIX_SHIFT = 29n;

/** The same hash as blob_format.cc: eight bytes per step, then the tail byte by byte. */
export function hashBytes(bytes: Uint8Array): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let hash = OFFSET;
  let at = 0;

  for (; at + WORD <= bytes.length; at += WORD) {
    hash = ((hash ^ view.getBigUint64(at, true)) * PRIME) & MASK;
    hash ^= hash >> MIX_SHIFT;
  }

  for (; at < bytes.length; at += 1) hash = ((hash ^ BigInt(bytes[at] ?? 0)) * PRIME) & MASK;

  return hash ^ BigInt(bytes.length);
}

export type Header = { format: number; abi: number; sourceHash: bigint; buildId: string };

export function readHeader(file: Uint8Array): Header {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const id = file.subarray(BUILD_ID_AT, BUILD_ID_AT + BUILD_ID_BYTES);
  const end = id.indexOf(0);

  return {
    format: view.getUint32(FORMAT_AT, true),
    abi: view.getUint32(ABI_AT, true),
    sourceHash: view.getBigUint64(SOURCE_HASH_AT, true),
    buildId: new TextDecoder().decode(end < 0 ? id : id.subarray(0, end)),
  };
}

export function withBuildId(file: Uint8Array, buildId: string): Uint8Array {
  const copy = Uint8Array.from(file);

  copy.fill(0, BUILD_ID_AT, BUILD_ID_AT + BUILD_ID_BYTES);
  copy.set(new TextEncoder().encode(buildId).subarray(0, BUILD_ID_BYTES - 1), BUILD_ID_AT);

  return copy;
}

export function withAbi(file: Uint8Array, abi: number): Uint8Array {
  const copy = Uint8Array.from(file);

  new DataView(copy.buffer).setUint32(ABI_AT, abi, true);

  return copy;
}

/** Changes the payload with `change`, then rewrites the payload checksum so the header agrees. */
export function withPayloadChanged(file: Uint8Array, change: (payload: Uint8Array) => void): Uint8Array {
  const copy = Uint8Array.from(file);
  const payload = copy.subarray(HEADER_BYTES);

  change(payload);
  new DataView(copy.buffer).setBigUint64(PAYLOAD_HASH_AT, hashBytes(payload), true);

  return copy;
}

/** Flips the bits of `mask` in the byte at `at`. */
export function flipByte(bytes: Uint8Array, at: number, mask: number): void {
  bytes[at] = (bytes[at] ?? 0) ^ mask;
}
