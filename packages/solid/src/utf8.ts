/**
 * UTF-8 without TextEncoder: a bare V8 has none (it comes from the embedder, and scx embeds V8 with
 * no web APIs). A lone surrogate becomes U+FFFD, three bytes, which is what TextEncoder does, so the
 * decoder's UTF-8 check never sees an invalid string from JS.
 */

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const REPLACEMENT = 0xfffd;

function isHigh(unit: number): boolean {
  return unit >= HIGH_SURROGATE_START && unit <= HIGH_SURROGATE_END;
}

function isLow(unit: number): boolean {
  return unit >= LOW_SURROGATE_START && unit <= LOW_SURROGATE_END;
}

/** The code point starting at `at`, and how many UTF-16 units it took. */
function codePointAt(text: string, at: number): readonly [number, number] {
  const unit = text.charCodeAt(at);

  if (!isHigh(unit)) return [isLow(unit) ? REPLACEMENT : unit, 1];
  const next = at + 1 < text.length ? text.charCodeAt(at + 1) : 0;

  if (!isLow(next)) return [REPLACEMENT, 1];

  return [(unit - HIGH_SURROGATE_START) * 0x400 + (next - LOW_SURROGATE_START) + 0x10000, 2];
}

function bytesFor(codePoint: number): number {
  if (codePoint < 0x80) return 1;

  if (codePoint < 0x800) return 2;

  return codePoint < 0x10000 ? 3 : 4;
}

export function utf8Length(text: string): number {
  let bytes = 0;

  for (let at = 0; at < text.length; ) {
    const [codePoint, units] = codePointAt(text, at);

    bytes += bytesFor(codePoint);
    at += units;
  }

  return bytes;
}

const CONTINUATION = 0x80;
const SIX_BITS = 0x3f;

/** Writes the UTF-8 of one code point at `offset` and returns the offset after it. */
function putCodePoint(into: Uint8Array, offset: number, codePoint: number): number {
  const count = bytesFor(codePoint);

  if (count === 1) {
    into[offset] = codePoint;

    return offset + 1;
  }

  const lead = [0, 0, 0xc0, 0xe0, 0xf0][count] ?? 0;

  into[offset] = lead | (codePoint >> (6 * (count - 1)));

  for (let index = 1; index < count; index += 1) {
    into[offset + index] = CONTINUATION | ((codePoint >> (6 * (count - 1 - index))) & SIX_BITS);
  }

  return offset + count;
}

/** Writes `text` at `offset`. The caller made room with utf8Length. Returns the byte count. */
export function encodeUtf8(into: Uint8Array, offset: number, text: string): number {
  let at = offset;

  for (let index = 0; index < text.length; ) {
    const [codePoint, units] = codePointAt(text, index);

    at = putCodePoint(into, at, codePoint);
    index += units;
  }

  return at - offset;
}
