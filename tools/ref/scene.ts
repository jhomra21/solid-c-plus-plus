/**
 * Reads the scene file of `--drive`'s `snap` step: the tree-order draw instances and the glyph atlas of one frame (the format is in
 * README.md). Field offsets come from schema/instance.json. Anything the reader has no rule for is refused, so a new layout, field
 * or flag cannot be read past in silence.
 */
import instanceSchema from "../../schema/instance.json" with { type: "json" };

export type Vec4 = readonly [number, number, number, number];

/** One box or shadow. Colors are bytes, straight alpha. */
export type BoxInstance = {
  readonly rect: Vec4;
  readonly radii: Vec4;
  readonly gradient: Vec4;
  readonly clip: Vec4;
  readonly fill: Vec4;
  readonly fill_to: Vec4;
  readonly border_color: Vec4;
  readonly border_width: number;
  readonly opacity: number;
  readonly blur: number;
  readonly clip_radius: number;
  readonly flags: number;
};

export type GlyphInstance = {
  readonly rect: Vec4;
  readonly uv: Vec4;
  readonly clip: Vec4;
  readonly color: Vec4;
  readonly opacity: number;
  readonly clip_radius: number;
  readonly flags: number;
};

export type Draw = { readonly glyph: boolean; readonly index: number };

export type RefScene = {
  readonly width: number;
  readonly height: number;
  readonly clear: readonly [number, number, number];
  readonly scale: number;
  readonly rects: readonly BoxInstance[];
  readonly glyphs: readonly GlyphInstance[];
  /** The draw order across both lists. */
  readonly order: readonly Draw[];
  readonly atlas: { readonly side: number; readonly version: number; readonly pixels: Uint8Array };
};

type Field = { readonly name: string; readonly type: string };

type Schema = { readonly flags: readonly { readonly name: string }[]; readonly instances: readonly { readonly name: string; readonly fields: readonly Field[] }[] };

type FieldType = "rect" | "f32x4" | "rgba8" | "f32" | "u32";

const FIELD_BYTES = { rect: 16, f32x4: 16, rgba8: 4, f32: 4, u32: 4 } satisfies Record<FieldType, number>;

const PAINT_RULES = {
  rect: "rect", radii: "f32x4", gradient: "f32x4", clip: "rect", fill: "rgba8", fill_to: "rgba8", border_color: "rgba8",
  border_width: "f32", opacity: "f32", blur: "f32", clip_radius: "f32", flags: "u32",
} satisfies Record<keyof BoxInstance, FieldType>;

const GLYPH_RULES = { rect: "rect", uv: "rect", clip: "rect", color: "rgba8", opacity: "f32", clip_radius: "f32", flags: "u32" } satisfies Record<keyof GlyphInstance, FieldType>;

const KINDS = ["paint", "glyph"];
const FLAGS = ["shadow", "gradient", "clip"];

const MAGIC = "SCXS";
const VERSION = 1;
const HEADER_BYTES = 64;
const RUN_BYTES = 12;

type Layout<Name extends string> = { readonly stride: number; readonly offset: (name: Name) => number };

function layoutOf<Name extends string>(schema: Schema, kind: string, rules: Readonly<Record<Name, FieldType>>): Layout<Name> {
  const expected = new Map<string, FieldType>(Object.entries<FieldType>(rules));
  const offsets = new Map<string, number>();
  let stride = 0;

  for (const field of schema.instances.find((instance) => instance.name === kind)?.fields ?? []) {
    const type = expected.get(field.name);

    if (type === undefined) throw new Error(`schema/instance.json: the reader has no rule for the field "${field.name}" of ${kind}`);

    if (type !== field.type) throw new Error(`schema/instance.json: the field "${field.name}" of ${kind} is ${field.type}, the reader reads ${type}`);
    offsets.set(field.name, stride);
    stride += FIELD_BYTES[type];
  }

  const offset = (name: string): number => {
    const found = offsets.get(name);

    if (found === undefined) throw new Error(`schema/instance.json: ${kind} has no field "${name}"`);

    return found;
  };

  for (const name of expected.keys()) offset(name);

  return { stride, offset };
}

/** Refuses a schema with an instance kind or a flag the reader does not know, and returns the known flag bits. */
function flagMask(schema: Schema): number {
  const kind = schema.instances.find((instance) => !KINDS.includes(instance.name));

  if (kind !== undefined) throw new Error(`schema/instance.json: the reader has no rule for the instance kind "${kind.name}"`);

  for (const [bit, flag] of schema.flags.entries()) {
    if (FLAGS[bit] !== flag.name) throw new Error(`schema/instance.json: the reader has no rule for the flag "${flag.name}" at bit ${bit}`);
  }

  return (1 << schema.flags.length) - 1;
}

type Header = Pick<RefScene, "width" | "height" | "clear" | "scale"> & {
  readonly strides: readonly [number, number];
  readonly rects: number;
  readonly glyphs: number;
  readonly runs: number;
  readonly side: number;
  readonly atlasVersion: number;
};

function readHeader(view: DataView): Header {
  if (view.byteLength < HEADER_BYTES) throw new Error(`cut scene file: ${view.byteLength} bytes, the header alone is ${HEADER_BYTES}`);
  const magic = String.fromCodePoint(...new Uint8Array(view.buffer, view.byteOffset, 4));

  if (magic !== MAGIC) throw new Error(`not a scene file: it starts with ${JSON.stringify(magic)}, not "${MAGIC}"`);
  const word = (offset: number) => view.getUint32(offset, true);
  const float = (offset: number) => view.getFloat32(offset, true);

  if (word(4) !== VERSION) throw new Error(`the scene file has version ${word(4)}, the reader knows ${VERSION}`);

  return {
    width: word(8),
    height: word(12),
    clear: [float(16), float(20), float(24)],
    scale: float(28),
    strides: [word(32), word(36)],
    rects: word(40),
    glyphs: word(44),
    runs: word(48),
    side: word(52),
    atlasVersion: Number(view.getBigUint64(56, true)),
  };
}

function checkLength(header: Header, length: number): void {
  const [paint, glyph] = header.strides;
  const expected = HEADER_BYTES + header.rects * paint + header.glyphs * glyph + header.runs * RUN_BYTES + header.side ** 2;
  const counts = `${header.rects} boxes, ${header.glyphs} glyphs, ${header.runs} runs and an atlas of side ${header.side}`;

  if (length < expected) throw new Error(`cut scene file: ${counts} take ${expected} bytes, the file has ${length}`);

  if (length > expected) throw new Error(`the scene file has ${length - expected} bytes after its ${counts}`);
}

function fieldsAt<Name extends string>(view: DataView, base: number, layout: Layout<Name>) {
  const at = (name: Name) => base + layout.offset(name);
  const f32 = (offset: number) => view.getFloat32(offset, true);
  const byte = (offset: number) => view.getUint8(offset);

  return {
    f32: (name: Name) => f32(at(name)),
    u32: (name: Name) => view.getUint32(at(name), true),
    floats: (name: Name): Vec4 => [f32(at(name)), f32(at(name) + 4), f32(at(name) + 8), f32(at(name) + 12)],
    color: (name: Name): Vec4 => [byte(at(name)), byte(at(name) + 1), byte(at(name) + 2), byte(at(name) + 3)],
  };
}

function readBox(view: DataView, base: number, layout: Layout<keyof BoxInstance>): BoxInstance {
  const field = fieldsAt(view, base, layout);

  return {
    rect: field.floats("rect"),
    radii: field.floats("radii"),
    gradient: field.floats("gradient"),
    clip: field.floats("clip"),
    fill: field.color("fill"),
    fill_to: field.color("fill_to"),
    border_color: field.color("border_color"),
    border_width: field.f32("border_width"),
    opacity: field.f32("opacity"),
    blur: field.f32("blur"),
    clip_radius: field.f32("clip_radius"),
    flags: field.u32("flags"),
  };
}

function readGlyph(view: DataView, base: number, layout: Layout<keyof GlyphInstance>): GlyphInstance {
  const field = fieldsAt(view, base, layout);

  return {
    rect: field.floats("rect"),
    uv: field.floats("uv"),
    clip: field.floats("clip"),
    color: field.color("color"),
    opacity: field.f32("opacity"),
    clip_radius: field.f32("clip_radius"),
    flags: field.u32("flags"),
  };
}

function checkFlags(instances: readonly { readonly flags: number }[], what: string, mask: number): void {
  for (const [index, { flags }] of instances.entries()) {
    if ((flags & ~mask) !== 0) throw new Error(`${what} ${index}: flags ${flags} has a bit schema/instance.json does not name`);
  }
}

type DrawnList = { readonly name: string; readonly length: number; next: number };

/** Adds the draws of one run: it must start where its list's last run ended and stay inside the list. */
function addRun(view: DataView, at: number, run: number, lists: readonly [DrawnList, DrawnList], order: Draw[]): void {
  const word = (offset: number) => view.getUint32(at + offset, true);
  const [kind, first, count] = [word(0), word(4), word(8)];

  if (kind > 1) throw new Error(`run ${run}: kind ${kind} is neither boxes (0) nor glyphs (1)`);
  const list = lists[kind === 1 ? 1 : 0];

  if (first !== list.next || first + count > list.length) {
    throw new Error(`run ${run}: ${count} ${list.name} from ${first} of ${list.length}, after ${list.next} already drawn`);
  }

  for (let index = first; index < first + count; index += 1) order.push({ glyph: kind === 1, index });
  list.next += count;
}

/** The draw order of the runs, which name every instance of each list once, in list order, as paint writes them. */
function readOrder(view: DataView, base: number, header: Header): Draw[] {
  const order: Draw[] = [];
  const boxes: DrawnList = { name: "boxes", length: header.rects, next: 0 };
  const glyphs: DrawnList = { name: "glyphs", length: header.glyphs, next: 0 };

  for (let run = 0; run < header.runs; run += 1) addRun(view, base + run * RUN_BYTES, run, [boxes, glyphs], order);

  for (const { name, length, next } of [boxes, glyphs]) {
    if (next !== length) throw new Error(`the runs draw ${next} of ${length} ${name}`);
  }

  return order;
}

export function readScene(bytes: Uint8Array, schema: Schema = instanceSchema): RefScene {
  const mask = flagMask(schema);
  const paint = layoutOf<keyof BoxInstance>(schema, "paint", PAINT_RULES);
  const glyph = layoutOf<keyof GlyphInstance>(schema, "glyph", GLYPH_RULES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = readHeader(view);
  const [boxStride, glyphStride] = header.strides;

  if (boxStride !== paint.stride) throw new Error(`box stride ${boxStride} in the file, ${paint.stride} in schema/instance.json`);

  if (glyphStride !== glyph.stride) throw new Error(`glyph stride ${glyphStride} in the file, ${glyph.stride} in schema/instance.json`);
  checkLength(header, view.byteLength);

  const glyphsAt = HEADER_BYTES + header.rects * paint.stride;
  const runsAt = glyphsAt + header.glyphs * glyph.stride;
  const atlasAt = runsAt + header.runs * RUN_BYTES;
  const rects = Array.from({ length: header.rects }, (_, index) => readBox(view, HEADER_BYTES + index * paint.stride, paint));
  const glyphs = Array.from({ length: header.glyphs }, (_, index) => readGlyph(view, glyphsAt + index * glyph.stride, glyph));

  checkFlags(rects, "box", mask);
  checkFlags(glyphs, "glyph", mask);
  const { width, height, clear, scale, side, atlasVersion } = header;
  const atlas = { side, version: atlasVersion, pixels: new Uint8Array(bytes.slice(atlasAt)) };

  return { width, height, clear, scale, rects, glyphs, order: readOrder(view, runsAt, header), atlas };
}
