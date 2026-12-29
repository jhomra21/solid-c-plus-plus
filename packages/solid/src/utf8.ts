/**
 * UTF-8 without TextEncoder: a bare V8 has none (it comes from the embedder, and scx embeds V8 with
 * no web APIs). A lone surrogate becomes U+FFFD, three bytes, which is what TextEncoder does, so the
 * decoder's UTF-8 check never sees an invalid string from JS.
 *
 * Ways it can fail, each a text of [utf8-strings] (tools/e2e/solid-writer.test.ts):
 *  1. A width changes at the wrong unit: U+007F and U+0080, U+07FF and U+0800, U+FFFF.
 *  2. A pair is split, or its two ends are wrong: U+10000 and U+10FFFF are four bytes each.
 *  3. A high surrogate takes a unit that is not its low one: before another pair it is U+FFFD alone and the pair stays.
 *  4. A low surrogate on its own, or a high one that ends the text, is not U+FFFD.
 *  5. utf8Length and encodeUtf8 disagree, so a text is cut or runs into the next one.
 *  6. NUL ends the text.
 */

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const REPLACEMENT = 0xfffd;

const CONTINUATION = 0x80;
const SIX_BITS = 0x3f;

// These loops run once a letter and allocate nothing: JavaScriptCore without a JIT spends about seven times as long on a
// version that returns a [code point, units] pair for each letter.

function isHigh(unit: number): boolean {
  return unit >= HIGH_SURROGATE_START && unit <= HIGH_SURROGATE_END;
}

/** Whether the unit at `at` is the second half of a pair; false past the end of the text. */
function isLowAt(text: string, at: number): boolean {
  if (at >= text.length) return false;
  const unit = text.charCodeAt(at);

  return unit >= LOW_SURROGATE_START && unit <= LOW_SURROGATE_END;
}

export function utf8Length(text: string): number {
  const units = text.length;
  let bytes = units;

  for (let at = 0; at < units; at += 1) {
    const unit = text.charCodeAt(at);

    if (unit < 0x80) continue;

    if (unit < 0x800) {
      bytes += 1;
      continue;
    }

    // Three bytes, a lone surrogate's U+FFFD too; a pair is four bytes for two units.
    bytes += 2;

    if (isHigh(unit) && isLowAt(text, at + 1)) at += 1;
  }

  return bytes;
}

/** Writes a code point from U+0800 on, three or four bytes, and returns the offset after it. */
function putWide(into: Uint8Array, offset: number, codePoint: number): number {
  let at = offset;

  if (codePoint < 0x10000) {
    into[at] = 0xe0 | (codePoint >> 12);
  } else {
    into[at] = 0xf0 | (codePoint >> 18);
    at += 1;
    into[at] = CONTINUATION | ((codePoint >> 12) & SIX_BITS);
  }

  into[at + 1] = CONTINUATION | ((codePoint >> 6) & SIX_BITS);
  into[at + 2] = CONTINUATION | (codePoint & SIX_BITS);

  return at + 3;
}

/** Writes `text` at `offset`. The caller made room with utf8Length. Returns the byte count. */
export function encodeUtf8(into: Uint8Array, offset: number, text: string): number {
  const units = text.length;
  let at = offset;

  for (let index = 0; index < units; index += 1) {
    const unit = text.charCodeAt(index);

    if (unit < 0x80) {
      into[at] = unit;
      at += 1;
    } else if (unit < 0x800) {
      into[at] = 0xc0 | (unit >> 6);
      into[at + 1] = CONTINUATION | (unit & SIX_BITS);
      at += 2;
    } else if (unit < HIGH_SURROGATE_START || unit > LOW_SURROGATE_END) {
      at = putWide(into, at, unit);
    } else if (isHigh(unit) && isLowAt(text, index + 1)) {
      index += 1;
      at = putWide(into, at, (unit - HIGH_SURROGATE_START) * 0x400 + (text.charCodeAt(index) - LOW_SURROGATE_START) + 0x10000);
    } else {
      at = putWide(into, at, REPLACEMENT);
    }
  }

  return at - offset;
}
