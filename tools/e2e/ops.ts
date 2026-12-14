import { HEADER_WORDS, Opcode, PROTOCOL_MAGIC, PROTOCOL_VERSION } from "../../schema/generated/schema.ts";

/**
 * Builds op buffers for scx-ops-replay, word for word as the schema lays them out. This is a test tool
 * and not the JS writer (that is M3's): it can write anything, including buffers no writer would, so
 * the decoder's checks can be fed every kind of lie.
 */

export const RECORD_APPLY = 0;
export const RECORD_FLUSH = 1;

/** Writes a live slot (scx-ops-replay's own record: words are the slot and the float's bits). */
export const RECORD_LIVE = 2;

const WORD_BYTES = 4;
const OPCODE_BITS = 8;
const GENERATION_SHIFT = 24;

export type HeaderLies = {
  readonly magic?: number;
  readonly version?: number;
  readonly writeCursor?: number;
  readonly stringCursor?: number;
};

/** The id of slot `index` at generation `generation`. */
export function nodeId(index: number, generation = 0): number {
  return ((generation << GENERATION_SHIFT) | index) >>> 0;
}

export function f32Bits(value: number): number {
  const view = new DataView(new ArrayBuffer(WORD_BYTES));

  view.setFloat32(0, value, true);

  return view.getUint32(0, true);
}

/** The record that sets live slot `slot` to `value`, as the engine's own code would between two frames. */
export function liveRecord(slot: number, value: number): Buffer {
  const out = Buffer.alloc(5 * WORD_BYTES);

  out.writeUInt32LE(RECORD_LIVE, 0);
  out.writeUInt32LE(2, WORD_BYTES);
  out.writeUInt32LE(0, 2 * WORD_BYTES);
  out.writeUInt32LE(slot, 3 * WORD_BYTES);
  out.writeUInt32LE(f32Bits(value), 4 * WORD_BYTES);

  return out;
}

export function opHeader(opcode: number, wordCount: number): number {
  return ((wordCount << OPCODE_BITS) | opcode) >>> 0;
}

export class OpBatch {
  private readonly words: number[] = [];
  private readonly bytes: number[] = [];

  /** An op with the word count its arguments give, or the one the caller lies about. */
  raw(opcode: number, args: readonly number[], wordCount = args.length + 1): this {
    this.words.push(opHeader(opcode, wordCount), ...args);

    return this;
  }

  /** Bytes appended to the string arena; returns [offset, length]. */
  arena(bytes: readonly number[]): readonly [number, number] {
    const offset = this.bytes.length;

    this.bytes.push(...bytes);

    return [offset, bytes.length];
  }

  private text(value: string): readonly [number, number] {
    return this.arena([...new TextEncoder().encode(value)]);
  }

  create(id: number, type: number): this {
    return this.raw(Opcode.create, [id, type]);
  }

  createText(id: number, value: string): this {
    return this.raw(Opcode.createText, [id, ...this.text(value)]);
  }

  /** CREATE_TEXT with an arbitrary offset and length, whatever the arena holds. */
  createTextAt(id: number, offset: number, length: number): this {
    return this.raw(Opcode.createText, [id, offset, length]);
  }

  destroy(id: number): this {
    return this.raw(Opcode.destroy, [id]);
  }

  insert(parent: number, child: number, before = 0): this {
    return this.raw(Opcode.insert, [parent, child, before]);
  }

  remove(parent: number, child: number): this {
    return this.raw(Opcode.remove, [parent, child]);
  }

  setF32(id: number, prop: number, value: number): this {
    return this.raw(Opcode.setF32, [id, prop, f32Bits(value)]);
  }

  setU32(id: number, prop: number, value: number): this {
    return this.raw(Opcode.setU32, [id, prop, value]);
  }

  setColor(id: number, prop: number, value: number): this {
    return this.raw(Opcode.setColor, [id, prop, value]);
  }

  setStr(id: number, prop: number, value: string): this {
    return this.raw(Opcode.setStr, [id, prop, ...this.text(value)]);
  }

  styleBlock(id: number, entries: readonly (readonly [number, number])[], count = entries.length): this {
    return this.raw(Opcode.setStyleBlock, [id, count, ...entries.flat()]);
  }

  unset(id: number, prop: number): this {
    return this.raw(Opcode.unset, [id, prop]);
  }

  setText(id: number, value: string): this {
    return this.raw(Opcode.setText, [id, ...this.text(value)]);
  }

  listen(id: number, mask: number): this {
    return this.raw(Opcode.listen, [id, mask]);
  }

  bindLive(id: number, prop: number, slot: number, scale: number, offset: number): this {
    return this.raw(Opcode.bindLive, [id, prop, slot, f32Bits(scale), f32Bits(offset)]);
  }

  animate(id: number, prop: number, target: number, token: number): this {
    return this.raw(Opcode.animate, [id, prop, f32Bits(target), token]);
  }

  command(id: number, command: number, args: readonly number[] = []): this {
    return this.raw(Opcode.command, [id, command, ...args]);
  }

  commit(frameSeq: number): this {
    return this.raw(Opcode.commit, [frameSeq]);
  }

  /** The record scx-ops-replay reads: the whole buffer as the engine will see it, then the strings. */
  record(kind = RECORD_APPLY, lies: HeaderLies = {}): Buffer {
    const header = [
      lies.magic ?? PROTOCOL_MAGIC,
      lies.version ?? PROTOCOL_VERSION,
      lies.writeCursor ?? HEADER_WORDS + this.words.length,
      lies.stringCursor ?? this.bytes.length,
      0,
    ];

    const all = [...header, ...this.words];
    const padding = (WORD_BYTES - (this.bytes.length % WORD_BYTES)) % WORD_BYTES;
    const out = Buffer.alloc(3 * WORD_BYTES + all.length * WORD_BYTES + this.bytes.length + padding);

    out.writeUInt32LE(kind, 0);
    out.writeUInt32LE(all.length, WORD_BYTES);
    out.writeUInt32LE(this.bytes.length, 2 * WORD_BYTES);
    all.forEach((word, index) => out.writeUInt32LE(word >>> 0, (3 + index) * WORD_BYTES));
    Buffer.from(this.bytes).copy(out, (3 + all.length) * WORD_BYTES);

    return out;
  }
}
