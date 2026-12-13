import { crc32, deflateSync, inflateSync } from "node:zlib";

export type Image = { readonly width: number; readonly height: number; readonly rgba: Uint8Array };

export type Pixel = readonly [number, number, number, number];

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BYTES_PER_PIXEL = 4;
const RGBA_COLOR_TYPE = 6;

type Chunk = { readonly type: string; readonly data: Buffer };

function readChunks(bytes: Buffer): Chunk[] {
  if (!SIGNATURE.every((value, index) => bytes[index] === value)) throw new Error("not a PNG file");
  const chunks: Chunk[] = [];

  for (let offset = SIGNATURE.length; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);

    chunks.push({ type, data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }

  return chunks;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpLeft = Math.abs(estimate - upLeft);

  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) return left;

  return distanceUp <= distanceUpLeft ? up : upLeft;
}

/** Predicts one byte from its neighbours, as PNG filter type `filter` does. */
function predictor(filter: number, left: number, up: number, upLeft: number): number {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4:
      return paeth(left, up, upLeft);
    default:
      throw new Error(`unknown PNG filter ${filter}`);
  }
}

/** Reads the already-decoded byte `back` pixels left and `up` rows above the given one. */
function neighbour(out: Uint8Array, stride: number, row: number, column: number, back: number, up: number): number {
  if (column < back * BYTES_PER_PIXEL || row < up) return 0;

  return out[(row - up) * stride + column - back * BYTES_PER_PIXEL] ?? 0;
}

function unfilter(raw: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * BYTES_PER_PIXEL;
  const out = new Uint8Array(stride * height);

  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)] ?? 0;

    for (let column = 0; column < stride; column += 1) {
      const encoded = raw[row * (stride + 1) + 1 + column] ?? 0;
      const left = neighbour(out, stride, row, column, 1, 0);
      const up = neighbour(out, stride, row, column, 0, 1);
      const upLeft = neighbour(out, stride, row, column, 1, 1);

      out[row * stride + column] = (encoded + predictor(filter, left, up, upLeft)) & 0xff;
    }
  }

  return out;
}

/** Decodes an 8-bit RGBA PNG, the format scx writes. Any other format throws. */
export function decodePng(bytes: Buffer): Image {
  const chunks = readChunks(bytes);
  const header = chunks.find((chunk) => chunk.type === "IHDR")?.data;

  if (header === undefined) throw new Error("PNG has no IHDR");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);

  if (header[8] !== 8 || header[9] !== RGBA_COLOR_TYPE || header[12] !== 0) throw new Error("expected a non-interlaced 8-bit RGBA PNG");
  const compressed = Buffer.concat(chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data));

  return { width, height, rgba: unfilter(inflateSync(compressed), width, height) };
}

export function pixelAt(image: Image, x: number, y: number): Pixel {
  const offset = (y * image.width + x) * BYTES_PER_PIXEL;

  return [image.rgba[offset] ?? 0, image.rgba[offset + 1] ?? 0, image.rgba[offset + 2] ?? 0, image.rgba[offset + 3] ?? 0];
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4);
  const tail = Buffer.alloc(4);

  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));

  return Buffer.concat([head, body, tail]);
}

/** An 8-bit RGBA PNG of the image, for the artifacts a test writes. */
export function encodePng(image: Image): Buffer {
  const header = Buffer.alloc(13);
  const stride = image.width * 4;
  const raw = Buffer.alloc((stride + 1) * image.height);

  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(6, 9);

  for (let row = 0; row < image.height; row += 1) {
    raw.set(image.rgba.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  }

  return Buffer.concat([Buffer.from(SIGNATURE), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))]);
}
