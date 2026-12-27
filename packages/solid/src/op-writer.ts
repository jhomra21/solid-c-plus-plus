import { HEADER_WORDS, Opcode, PROTOCOL_MAGIC, PROTOCOL_VERSION } from "../../../schema/generated/schema.ts";

import { opsView, stringsView } from "./host.ts";
import type { Host } from "./host.ts";
import { encodeUtf8, utf8Length } from "./utf8.ts";

/**
 * The TS twin of engine/tree/src/op_writer.cc: the same ops, the same words, in the same order. JS
 * writes straight into the buffers the C++ OpWriter uses, and C++ applies them at COMMIT through the
 * Document, so there is one mutation path (plan section 2).
 *
 * Ways this writer can disagree with the C++ decoder, written before the code (D-18). Each has an
 * E2E case in tools/e2e/solid-writer.test.ts that runs the real executable.
 *
 *  1. The op header packs the word count wrongly (it is opcode | words << 8, header word included).
 *     A wrong count makes the decoder read the next op from the wrong place. Every op goes through
 *     one function, writeOp, which counts the words it writes. [word-count]
 *  2. Floats are written as numbers instead of IEEE-754 bits, or with the wrong byte order. f32Bits
 *     converts through one Float32Array and the writer refuses a host whose byte order is not
 *     little endian. [float-bits]
 *  3. A string's offset or length is wrong, or the arena is not UTF-8. Offsets come from the
 *     stringCursor in the shared header, lengths from utf8Length, bytes from encodeUtf8, which has
 *     no TextEncoder to lean on and turns a lone surrogate into U+FFFD. [utf8-strings]
 *  4. The writer keeps its own copy of a cursor and the engine moves it (flushChunk empties the
 *     buffer and starts a new string arena). There is no copy: both cursors live only in the shared
 *     header, and every op reads them there. [chunk-flush]
 *  5. The engine replaced the buffers and the views are stale. A detached view has byteLength 0;
 *     the writer checks before every op and asks the host for buffers() again. [stale-views]
 *  6. Ids drift: the writer's id allocator and the decoder's tree disagree after a rejected batch
 *     (the decoder dropped it, the writer already used the ids). Recorded, not fixed: M3 reports the
 *     rejection and treats the app as broken; Phase 2 adds a resync. [rejected-batch]
 *  7. The id's generation wraps (8 bits) or all 2^24 - 2 slots are in use. The allocator mirrors
 *     IdAllocator: a released slot comes back with generation + 1, and running out sets a sticky
 *     error instead of returning id 0. [id-reuse]
 *  8. frameSeq does not strictly increase. The writer reads the header's frameSeq once, at
 *     construction, and adds 1 at each COMMIT, like the C++ writer. [frame-seq]
 *  9. An op is half written when the buffer is full. reserve() checks the whole op (words and
 *     string bytes) first, flushes a chunk once, checks again, and only then writes; an op that
 *     cannot fit even in an empty buffer sets a sticky overflow error. [overflow]
 * 10. A prop gets the wrong op for its kind (a color through SET_F32). The prop table in props.ts
 *     comes from the generated schema and picks the op from the prop's kind; the decoder still
 *     checks the pairing and answers prop_type_mismatch. [prop-kind]
 *
 * Errors are sticky, like the C++ writer's: the first failure is kept, later writes do nothing,
 * and ok says whether every write so far went in.
 */

export type WriteError = "none" | "overflow" | "chunk_rejected" | "out_of_ids";

const OPCODE_BITS = 8;
const INDEX_BITS = 24;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
const GENERATION_MASK = 0xff;
const FIRST_FREE_INDEX = 2;
const ROOT_INDEX = 1;

const HEADER_MAGIC_WORD = 0;
const HEADER_VERSION_WORD = 1;
const HEADER_WRITE_CURSOR_WORD = 2;
const HEADER_STRING_CURSOR_WORD = 3;
const HEADER_FRAME_SEQ_WORD = 4;

/** The window root: index 1, generation 0. The engine creates it. */
export const ROOT_ID = ROOT_INDEX;

export function makeId(index: number, generation: number): number {
  return (((generation & GENERATION_MASK) << INDEX_BITS) | (index & INDEX_MASK)) >>> 0;
}

export function idIndex(id: number): number {
  return id & INDEX_MASK;
}

export function idGeneration(id: number): number {
  return id >>> INDEX_BITS;
}

/** Hands out ids and reuses slots with a new generation, exactly like tree::IdAllocator. */
export class IdAllocator {
  private nextIndex = FIRST_FREE_INDEX;
  private readonly free: number[] = [];

  /** A fresh id, or 0 when every slot is live. */
  allocate(): number {
    const reused = this.free.pop();

    if (reused !== undefined) return reused;

    if (this.nextIndex > INDEX_MASK) return 0;
    const id = makeId(this.nextIndex, 0);

    this.nextIndex += 1;

    return id;
  }

  release(id: number): void {
    if (idIndex(id) < FIRST_FREE_INDEX) return;
    this.free.push(makeId(idIndex(id), idGeneration(id) + 1));
  }
}

const scratchFloat = new Float32Array(1);
const scratchBits = new Uint32Array(scratchFloat.buffer);

/** The IEEE-754 single-precision bits of a number, as the C++ side's std::bit_cast gives them. */
export function f32Bits(value: number): number {
  scratchFloat[0] = value;

  return scratchBits[0] ?? 0;
}

function isLittleEndian(): boolean {
  return new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
}

/** One entry of a SET_STYLE_BLOCK: the prop id and its raw word. */
export type StyleBits = readonly [prop: number, bits: number];

export class OpWriter {
  private readonly host: Host;
  private readonly ids = new IdAllocator();
  private words: Uint32Array = new Uint32Array(0);
  private strings: Uint8Array = new Uint8Array(0);
  private failure: WriteError = "none";
  private frameSeq = 0;

  constructor(host: Host) {
    if (!isLittleEndian()) throw new Error("scx needs a little-endian host");
    this.host = host;
    this.refresh();
    this.frameSeq = this.word(HEADER_FRAME_SEQ_WORD);
  }

  get ok(): boolean {
    return this.failure === "none";
  }

  get error(): WriteError {
    return this.failure;
  }

  clearError(): void {
    this.failure = "none";
  }

  /** Asks the host for the buffers again and checks that they are the ones this writer speaks. */
  refresh(): void {
    const buffers = this.host.buffers();

    if (buffers.version !== PROTOCOL_VERSION) {
      throw new Error(`the engine speaks op protocol ${buffers.version}, this writer ${PROTOCOL_VERSION}`);
    }

    this.words = opsView(buffers);
    this.strings = stringsView(buffers);

    if (this.word(HEADER_MAGIC_WORD) !== PROTOCOL_MAGIC || this.word(HEADER_VERSION_WORD) !== PROTOCOL_VERSION) {
      throw new Error("the op buffer header is not an scx header");
    }
  }

  private word(index: number): number {
    return this.words[index] ?? 0;
  }

  private ensureViews(): void {
    if (this.words.byteLength === 0 || this.strings.byteLength === 0) this.refresh();
  }

  allocateId(): number {
    const id = this.ids.allocate();

    if (id === 0 && this.failure === "none") this.failure = "out_of_ids";

    return id;
  }

  releaseId(id: number): void {
    this.ids.release(id);
  }

  private fits(wordCount: number, stringBytes: number): boolean {
    return (
      this.word(HEADER_WRITE_CURSOR_WORD) + wordCount <= this.words.length &&
      this.word(HEADER_STRING_CURSOR_WORD) + stringBytes <= this.strings.length
    );
  }

  /** Makes room for the whole op, flushing one chunk if needed. False sets the sticky error. */
  private reserve(wordCount: number, stringBytes: number): boolean {
    if (this.fits(wordCount, stringBytes)) return true;

    // An op that cannot fit even an empty buffer fails the batch here, without a flush.
    if (HEADER_WORDS + wordCount > this.words.length || stringBytes > this.strings.length) {
      this.failure = "overflow";

      return false;
    }

    const hasOps = this.word(HEADER_WRITE_CURSOR_WORD) > HEADER_WORDS;

    if (!hasOps) {
      this.failure = "overflow";

      return false;
    }

    if (!this.host.flushChunk()) {
      this.failure = "chunk_rejected";

      return false;
    }

    this.ensureViews();

    if (this.fits(wordCount, stringBytes)) return true;
    this.failure = "overflow";

    return false;
  }

  /** Writes one op: the header word, the fixed words, and for text ops the offset and length. */
  private writeOp(opcode: number, args: readonly number[], text: string | undefined): void {
    if (this.failure !== "none") return;
    this.ensureViews();
    const textBytes = text === undefined ? 0 : utf8Length(text);
    const wordCount = 1 + args.length + (text === undefined ? 0 : 2);

    if (!this.reserve(wordCount, textBytes)) return;
    const stringOffset = this.word(HEADER_STRING_CURSOR_WORD);
    let cursor = this.word(HEADER_WRITE_CURSOR_WORD);

    if (text !== undefined) {
      encodeUtf8(this.strings, stringOffset, text);
      this.words[HEADER_STRING_CURSOR_WORD] = stringOffset + textBytes;
    }

    this.words[cursor] = ((wordCount << OPCODE_BITS) | opcode) >>> 0;
    cursor += 1;

    for (const arg of args) {
      this.words[cursor] = arg >>> 0;
      cursor += 1;
    }

    if (text !== undefined) {
      this.words[cursor] = stringOffset;
      this.words[cursor + 1] = textBytes;
      cursor += 2;
    }

    this.words[HEADER_WRITE_CURSOR_WORD] = cursor;
  }

  create(id: number, type: number): void {
    this.writeOp(Opcode.create, [id, type], undefined);
  }

  createText(id: number, text: string): void {
    this.writeOp(Opcode.createText, [id], text);
  }

  destroy(id: number): void {
    this.writeOp(Opcode.destroy, [id], undefined);
  }

  /** Inserts `child` into `parent` before `before`, or last when `before` is 0. */
  insert(parent: number, child: number, before = 0): void {
    this.writeOp(Opcode.insert, [parent, child, before], undefined);
  }

  remove(parent: number, child: number): void {
    this.writeOp(Opcode.remove, [parent, child], undefined);
  }

  setF32(id: number, prop: number, value: number): void {
    this.writeOp(Opcode.setF32, [id, prop, f32Bits(value)], undefined);
  }

  setU32(id: number, prop: number, value: number): void {
    this.writeOp(Opcode.setU32, [id, prop, value], undefined);
  }

  setColor(id: number, prop: number, rgba: number): void {
    this.writeOp(Opcode.setColor, [id, prop, rgba], undefined);
  }

  setStr(id: number, prop: number, value: string): void {
    this.writeOp(Opcode.setStr, [id, prop], value);
  }

  setStyleBlock(id: number, entries: readonly StyleBits[]): void {
    const args = [id, entries.length];

    for (const [prop, bits] of entries) args.push(prop, bits);
    this.writeOp(Opcode.setStyleBlock, args, undefined);
  }

  unset(id: number, prop: number): void {
    this.writeOp(Opcode.unset, [id, prop], undefined);
  }

  setText(id: number, text: string): void {
    this.writeOp(Opcode.setText, [id], text);
  }

  listen(id: number, eventMask: number): void {
    this.writeOp(Opcode.listen, [id, eventMask], undefined);
  }

  bindLive(id: number, prop: number, slot: number, scale: number, offset: number): void {
    this.writeOp(Opcode.bindLive, [id, prop, slot, f32Bits(scale), f32Bits(offset)], undefined);
  }

  animate(id: number, prop: number, target: number, motionToken: number): void {
    this.writeOp(Opcode.animate, [id, prop, f32Bits(target), motionToken], undefined);
  }

  command(id: number, command: number, args: readonly number[] = []): void {
    this.writeOp(Opcode.command, [id, command, ...args], undefined);
  }

  /** Ends the batch with the next frame number and returns it, or 0 when the batch failed. */
  commit(): number {
    const seq = this.frameSeq + 1;

    this.writeOp(Opcode.commit, [seq], undefined);

    if (this.failure !== "none") return 0;
    this.frameSeq = seq;
    this.words[HEADER_FRAME_SEQ_WORD] = seq;

    return seq;
  }

  /** Drops the ops of a batch that failed to write, with the chunks already flushed, and forgets the failure. */
  discardBatch(): void {
    this.host.discardChunks();
    this.ensureViews();
    this.words[HEADER_WRITE_CURSOR_WORD] = HEADER_WORDS;
    this.words[HEADER_STRING_CURSOR_WORD] = 0;
    this.failure = "none";
  }
}
