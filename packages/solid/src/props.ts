import { ENUMS, PROPS } from "../../../schema/generated/schema.ts";

import type { PropInfo } from "../../../schema/generated/schema.ts";
import { f32Bits } from "./op-writer.ts";
import type { OpWriter, StyleBits } from "./op-writer.ts";
import type { Style } from "./style.ts";

/** The prop table from the generated schema, by name. */
const PROP_BY_NAME: ReadonlyMap<string, PropInfo> = new Map(PROPS.map((info) => [info.name, info]));

const ENUM_VALUES: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(ENUMS));

const COLOR_PATTERN = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;
const OPAQUE = 0xff;
const BYTE_BITS = 8;

/** A value an element prop or a style entry can hold. */
export type PropValue = string | number | boolean | undefined;

export function propInfo(name: string): PropInfo {
  const info = PROP_BY_NAME.get(name);

  if (info === undefined) throw new TypeError(`"${name}" is not an scx prop`);

  return info;
}

/** The packed 0xRRGGBBAA word of a color: "#rrggbb", "#rrggbbaa" or the number itself. */
export function colorBits(color: PropValue, name: string): number {
  const text = String(color);

  if (Number.isInteger(color)) return Number(color) >>> 0;
  const match = COLOR_PATTERN.exec(text);

  if (match === null || match[1] === undefined) {
    throw new TypeError(`${name} expects "#rrggbb", "#rrggbbaa" or a number, got ${text}`);
  }

  const digits = match[1];
  const packed = Number.parseInt(digits, 16);

  return (digits.length === 6 ? (packed << BYTE_BITS) | OPAQUE : packed) >>> 0;
}

function enumBits(info: PropInfo, value: PropValue): number {
  const names = ENUM_VALUES.get(info.enumName ?? "") ?? [];
  const index = names.indexOf(String(value));

  if (index < 0) throw new TypeError(`${info.name} expects one of ${names.join(", ")}, got ${String(value)}`);

  return index;
}

/**
 * The number a numeric prop is written as. The kind and the range come from the generated schema,
 * the same table the engine's decoder checks, so a value the engine would refuse throws here, at
 * the app's own call site, and never reaches a batch (D-61 Q5). A boolean is a number for a u32
 * prop (`clip`).
 */
function numberOf(info: PropInfo, value: PropValue): number {
  const number = Number(value);
  // A number is its own conversion (NaN is the one that is not equal to itself).
  const isNumber = value === number || Number.isNaN(value);
  const isFlag = info.kind === "u32" && (value === true || value === false);

  if (!isNumber && !isFlag) throw new TypeError(`${info.name} expects a number, got ${JSON.stringify(value) ?? "undefined"}`);

  checkRange(info, number);

  return number;
}

function checkRange(info: PropInfo, number: number): void {
  if (!Number.isFinite(number)) throw new RangeError(`${info.name} must be a finite number, got ${String(number)}`);

  if (info.min !== null && number < info.min) {
    throw new RangeError(`${info.name} must be at least ${info.min}, got ${number}`);
  }

  if (info.max !== null && number > info.max) {
    throw new RangeError(`${info.name} must be at most ${info.max}, got ${number}`);
  }
}

/** The raw word a prop's value is written as: f32 bits, an enum value, a color or a u32. */
export function bitsOf(info: PropInfo, value: PropValue): number {
  switch (info.kind) {
    case "f32":
      return f32Bits(numberOf(info, value));
    case "enum":
      return enumBits(info, value);
    case "color":
      return colorBits(value, info.name);
    case "u32":
      return numberOf(info, value) >>> 0;
    case "str":
      throw new TypeError(`${info.name} is a string prop and has no word`);
  }
}

/** Writes one prop with the op its kind needs. */
export function writeProp(writer: OpWriter, id: number, info: PropInfo, value: PropValue): void {
  switch (info.kind) {
    case "f32":
      writer.setF32(id, info.id, numberOf(info, value));
      break;
    case "color":
      writer.setColor(id, info.id, colorBits(value, info.name));
      break;
    case "str":
      if (String(value) !== value) throw new TypeError(`${info.name} expects a string, got ${String(value)}`);
      writer.setStr(id, info.id, value);
      break;
    default:
      writer.setU32(id, info.id, bitsOf(info, value));
  }
}

function styleEntries(style: Style): readonly (readonly [string, PropValue])[] {
  const entries: (readonly [string, PropValue])[] = [];

  for (const [name, value] of Object.entries<PropValue>(style)) {
    if (value !== undefined) entries.push([name, value]);
  }

  return entries;
}

function styleInfo(name: string): PropInfo {
  const info = propInfo(name);

  if (info.kind === "str") throw new TypeError(`${name} is a prop of the element, not of style`);

  return info;
}

/** The first style of an element: one SET_STYLE_BLOCK, like the C++ builder writes. */
export function writeStyleBlock(writer: OpWriter, id: number, style: Style): void {
  const entries: StyleBits[] = [];

  for (const [name, value] of styleEntries(style)) {
    const info = styleInfo(name);

    entries.push([info.id, bitsOf(info, value)]);
  }

  if (entries.length > 0) writer.setStyleBlock(id, entries);
}

/** A later style: only what changed is written, and what is gone is unset. */
export function writeStyleChanges(writer: OpWriter, id: number, style: Style, previous: Style): void {
  const before = new Map(styleEntries(previous));
  const now = new Map(styleEntries(style));

  for (const name of before.keys()) {
    if (!now.has(name)) writer.unset(id, styleInfo(name).id);
  }

  for (const [name, value] of now) {
    if (before.get(name) !== value) writeProp(writer, id, styleInfo(name), value);
  }
}
