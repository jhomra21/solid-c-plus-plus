/**
 * The scene file's reader on its own: rows R4, R23 and R28 to R30 of tools/ref/README.md, written before the reader. The offsets
 * here are written out by hand from engine/gpu/include/scx/gpu/instance.h, so the reader, which takes them from
 * schema/instance.json, is not checked against itself. The files the engine writes are checked in tools/e2e/drive.test.ts.
 */
import { describe, expect, test } from "bun:test";

import instanceSchema from "../../schema/instance.json" with { type: "json" };
import { readScene } from "./scene.ts";

const HEADER = 64;
const PAINT = 96;
const GLYPH = 64;

type Run = { readonly kind: number; readonly first: number; readonly count: number };

type Parts = { readonly boxes: readonly Uint8Array[]; readonly glyphs: readonly Uint8Array[]; readonly runs: readonly Run[]; readonly side: number };

/** An instance whose every field has a value no other field has: floats 1, 2, 3, ... and color bytes above 200. */
function instance(size: number, floats: readonly (readonly [number, number])[], colors: readonly number[], flags: readonly [number, number]): Uint8Array {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);

  for (const [offset, value] of floats) view.setFloat32(offset, value, true);

  for (const [at, offset] of colors.entries()) bytes.set([201 + at * 4, 202 + at * 4, 203 + at * 4, 204 + at * 4], offset);
  view.setUint32(flags[0], flags[1], true);

  return bytes;
}

const ascending = (offsets: readonly number[]) => offsets.map((offset, at) => [offset, at + 1] as const);

/** rect, radii, gradient and clip are 16 floats from 0; then three colors, border_width, opacity, blur, clip_radius, flags. */
const box = instance(PAINT, ascending([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 76, 80, 84, 88]), [64, 68, 72], [92, 7]);

/** rect, uv and clip are 12 floats from 0; then color, opacity, clip_radius, flags. */
const glyph = instance(GLYPH, ascending([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 52, 56]), [48], [60, 4]);

const ONE_EACH: Parts = { boxes: [box], glyphs: [glyph], runs: [{ kind: 0, first: 0, count: 1 }, { kind: 1, first: 0, count: 1 }], side: 2 };

function sceneBytes({ boxes, glyphs, runs, side }: Parts): Uint8Array {
  const bytes = new Uint8Array(HEADER + boxes.length * PAINT + glyphs.length * GLYPH + runs.length * 12 + side * side);
  const view = new DataView(bytes.buffer);

  bytes.set([0x53, 0x43, 0x58, 0x53]);
  const words: readonly (readonly [number, number])[] = [[4, 1], [8, 320], [12, 200], [32, PAINT], [36, GLYPH], [40, boxes.length], [44, glyphs.length], [48, runs.length], [52, side]];

  for (const [offset, value] of words) view.setUint32(offset, value, true);
  view.setFloat32(16, 0.25, true);
  view.setFloat32(20, 0.5, true);
  view.setFloat32(24, 0.75, true);
  view.setFloat32(28, 1.5, true);
  view.setBigUint64(56, 9n, true);
  let at = HEADER;

  for (const part of [...boxes, ...glyphs]) {
    bytes.set(part, at);
    at += part.length;
  }

  for (const run of runs) {
    for (const value of [run.kind, run.first, run.count]) {
      view.setUint32(at, value, true);
      at += 4;
    }
  }

  for (let pixel = 0; pixel < side * side; pixel += 1) bytes[at + pixel] = 10 + pixel;

  return bytes;
}

/** A copy of the good file with one 32-bit word changed. */
function altered(offset: number, value: number, parts: Parts = ONE_EACH): Uint8Array {
  const bytes = sceneBytes(parts);

  new DataView(bytes.buffer).setUint32(offset, value, true);

  return bytes;
}

describe("readScene", () => {
  test("[layout-read] every field of a box and of a glyph comes back from its own place", () => {
    const scene = readScene(sceneBytes(ONE_EACH));

    expect([scene.width, scene.height, scene.scale, scene.clear]).toEqual([320, 200, 1.5, [0.25, 0.5, 0.75]]);
    expect(scene.rects).toEqual([{
      rect: [1, 2, 3, 4], radii: [5, 6, 7, 8], gradient: [9, 10, 11, 12], clip: [13, 14, 15, 16],
      fill: [201, 202, 203, 204], fill_to: [205, 206, 207, 208], border_color: [209, 210, 211, 212],
      border_width: 17, opacity: 18, blur: 19, clip_radius: 20, flags: 7,
    }]);
    expect(scene.glyphs).toEqual([{ rect: [1, 2, 3, 4], uv: [5, 6, 7, 8], clip: [9, 10, 11, 12], color: [201, 202, 203, 204], opacity: 13, clip_radius: 14, flags: 4 }]);
    expect(scene.order).toEqual([{ glyph: false, index: 0 }, { glyph: true, index: 0 }]);
    expect([scene.atlas.side, scene.atlas.version, [...scene.atlas.pixels]]).toEqual([2, 9, [10, 11, 12, 13]]);
  });

  test("[layout-read] the reader takes the file from any place in a larger buffer", () => {
    const bytes = sceneBytes(ONE_EACH);
    const shifted = new Uint8Array(bytes.length + 3);

    shifted.set(bytes, 3);
    expect(readScene(shifted.subarray(3))).toEqual(readScene(bytes));
  });

  test("[scene-empty] a scene with no boxes, no glyphs or nothing at all is read", () => {
    const boxless = readScene(sceneBytes({ ...ONE_EACH, boxes: [], runs: [{ kind: 1, first: 0, count: 1 }] }));
    const empty = readScene(sceneBytes({ boxes: [], glyphs: [], runs: [], side: 2 }));

    expect([boxless.rects.length, boxless.glyphs.length, boxless.order]).toEqual([0, 1, [{ glyph: true, index: 0 }]]);
    expect([empty.rects.length, empty.glyphs.length, empty.order.length]).toEqual([0, 0, 0]);
  });

  test("[layout-version] a wrong magic, version or stride is refused and said", () => {
    expect(() => readScene(altered(0, 0x21212121))).toThrow("not a scene file");
    expect(() => readScene(altered(4, 2))).toThrow("version 2");
    expect(() => readScene(altered(32, 100))).toThrow("box stride 100");
    expect(() => readScene(altered(36, 60))).toThrow("glyph stride 60");
  });

  test("[scene-whole] a cut file, extra bytes and counts that do not fit the length are refused", () => {
    const bytes = sceneBytes(ONE_EACH);

    expect(() => readScene(bytes.subarray(0, 10))).toThrow("cut");
    expect(() => readScene(bytes.subarray(0, bytes.length - 1))).toThrow("cut");
    expect(() => readScene(new Uint8Array([...bytes, 0]))).toThrow("1 bytes after");
    expect(() => readScene(altered(40, 2))).toThrow("cut");
    expect(() => readScene(altered(44, 0))).toThrow("after");
  });

  test("[scene-order] runs that miss, repeat or overrun an instance, or name no kind, are refused", () => {
    const runs = (...list: readonly Run[]) => sceneBytes({ ...ONE_EACH, runs: list });
    const boxes = { kind: 0, first: 0, count: 1 };
    const glyphs = { kind: 1, first: 0, count: 1 };

    expect(() => readScene(runs(boxes))).toThrow("glyph");
    expect(() => readScene(runs(boxes, boxes, glyphs))).toThrow("run 1");
    expect(() => readScene(runs({ ...boxes, count: 2 }, glyphs))).toThrow("run 0");
    expect(() => readScene(runs({ ...boxes, kind: 2 }, glyphs))).toThrow("kind 2");
  });

  test("[scene-flags] an instance with a flag the schema does not name is refused", () => {
    expect(() => readScene(altered(HEADER + 92, 8))).toThrow("flags 8");
    expect(() => readScene(altered(HEADER + PAINT + 60, 16))).toThrow("flags 16");
  });

  test("[layout-version] a kind, field, type or flag of the schema that the reader has no rule for is refused", () => {
    const [paint, glyphs] = instanceSchema.instances;
    const bytes = sceneBytes(ONE_EACH);
    const withPaint = (fields: readonly { readonly name: string; readonly type: string }[]) => ({ flags: instanceSchema.flags, instances: [{ name: "paint", fields }, glyphs!] });

    expect(() => readScene(bytes, withPaint([...paint!.fields, { name: "softness", type: "f32" }]))).toThrow('no rule for the field "softness"');
    expect(() => readScene(bytes, withPaint(paint!.fields.map((field) => (field.name === "blur" ? { ...field, type: "u32" } : field))))).toThrow('"blur"');
    expect(() => readScene(bytes, withPaint(paint!.fields.filter((field) => field.name !== "blur")))).toThrow('"blur"');
    expect(() => readScene(bytes, { flags: instanceSchema.flags, instances: [...instanceSchema.instances, { name: "image", fields: [] }] })).toThrow('"image"');
    expect(() => readScene(bytes, { flags: [...instanceSchema.flags, { name: "inset" }], instances: instanceSchema.instances })).toThrow('"inset"');
  });
});
