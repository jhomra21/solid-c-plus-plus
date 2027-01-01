import { ENUMS, PROPS } from "../../../schema/generated/schema.ts";

import type { PropInfo } from "../../../schema/generated/schema.ts";
import { f32Bits } from "./op-writer.ts";
import type { OpWriter, StyleBits } from "./op-writer.ts";

/** The prop table from the generated schema, by name. */
const PROP_BY_NAME: ReadonlyMap<string, PropInfo> = new Map(PROPS.map((info) => [info.name, info]));

const ENUM_VALUES: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(ENUMS));

const COLOR_PATTERN = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;
const OPAQUE = 0xff;

/** The engine's range for a prop with no min or no max (kNoLimit in engine/tree/include/scx/tree/schema.h): a larger number is refused by its decoder. */
const NO_LIMIT = 1e30;
const U32_MAX = 4294967295;
const BYTE_BITS = 8;

/** A value an element prop or a style entry can hold. */
export type PropValue = string | number | boolean | undefined;

/** A value that is set. */
export type SetValue = string | number | boolean;

/**
 * What a node's style or its direct props wrote, for the next change to be compared with: name, value, name, value and so on, in the
 * order they were written. Every node keeps two of these for life, so it is one flat array: a Map takes several times the memory.
 */
export type Written = readonly SetValue[];

/** The record of every node that wrote nothing. A record is replaced, never changed in place, so all of them share this one. */
export const NOTHING_WRITTEN: Written = [];

/** Where `name` is in a record (its value is the next entry), or -1. */
export function indexOfName(written: Written, name: string): number {
  for (let at = 0; at < written.length; at += 2) {
    if (written[at] === name) return at;
  }

  return -1;
}

export function propInfo(name: string): PropInfo {
  const info = PROP_BY_NAME.get(name);

  if (info === undefined) throw new TypeError(`"${name}" is not an scx prop`);

  return info;
}

/** The node a prop is written on: its element type (the schema's name) and id. */
export type Target = { readonly kind: string; readonly id: number };

/** Throws when the schema does not let the prop be written on this element type, at the app's call site (D-61 Q5). */
export function checkTarget(info: PropInfo, target: Target): void {
  if (info.on === undefined || info.on.includes(target.kind)) return;
  const allowed = info.on.map((type) => `<${type}>`).join(" or ");

  throw new TypeError(`${info.name} is not a prop of <${target.kind}> (node ${target.id}); it goes on ${allowed}`);
}

/** The packed 0xRRGGBBAA word of a color: "#rrggbb", "#rrggbbaa" or the number itself. */
export function colorBits(color: PropValue, name: string): number {
  const text = String(color);

  if (Number.isInteger(color)) {
    const bits = Number(color);

    if (bits < 0 || bits > U32_MAX) throw new RangeError(`${name} expects a color number from 0 to ${U32_MAX}, got ${text}`);

    return bits;
  }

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
  // The value itself: String() would take an array of one name for the name.
  const index = names.findIndex((name) => name === value);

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

/** The range a number must be in: the schema's min and max, else the engine's range for no limit (a u32 is 0 to 2^32 - 1). */
function limitsOf(info: PropInfo): readonly [number, number] {
  if (info.kind === "u32") return [info.min ?? 0, info.max ?? U32_MAX];

  return [info.min ?? -NO_LIMIT, info.max ?? NO_LIMIT];
}

function checkRange(info: PropInfo, number: number): void {
  if (!Number.isFinite(number)) throw new RangeError(`${info.name} must be a finite number, got ${String(number)}`);

  if (info.kind === "u32" && !Number.isInteger(number)) throw new RangeError(`${info.name} must be a whole number, got ${number}`);
  const [min, max] = limitsOf(info);

  if (number < min) throw new RangeError(`${info.name} must be at least ${min}, got ${number}`);

  if (number > max) throw new RangeError(`${info.name} must be at most ${max}, got ${number}`);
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

function stringOf(info: PropInfo, value: PropValue): string {
  if (String(value) !== value) throw new TypeError(`${info.name} expects a string, got ${String(value)}`);

  return value;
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
      writer.setStr(id, info.id, stringOf(info, value));
      break;
    default:
      writer.setU32(id, info.id, bitsOf(info, value));
  }
}

function styleInfo(name: string): PropInfo {
  const info = propInfo(name);

  if (info.element === true) throw new TypeError(`${name} is a prop of the element, not of style`);

  return info;
}

/** Throws unless the style entry can be written on the node: the element type first, then the value. */
function checkStyleValue(target: Target, name: string, value: PropValue): PropInfo {
  const info = styleInfo(name);

  checkTarget(info, target);

  if (info.kind === "str") {
    stringOf(info, value);
  } else {
    bitsOf(info, value);
  }

  return info;
}

/**
 * The first style of an element: one SET_STYLE_BLOCK, like the C++ builder writes. A block carries words only, so a string
 * (fontFamily) follows it in its own SET_STR. Every entry is checked before the first op.
 */
export function writeStyleBlock(writer: OpWriter, target: Target, style: Written): void {
  const entries: StyleBits[] = [];
  const strings: (readonly [PropInfo, PropValue])[] = [];

  for (let at = 0; at < style.length; at += 2) {
    const name = String(style[at]);
    const info = styleInfo(name);

    checkTarget(info, target);

    if (info.kind === "str") {
      stringOf(info, style[at + 1]);
      strings.push([info, style[at + 1]]);
    } else {
      entries.push([info.id, bitsOf(info, style[at + 1])]);
    }
  }

  if (entries.length > 0) writer.setStyleBlock(target.id, entries);

  for (const [info, value] of strings) writeProp(writer, target.id, info, value);
}

/**
 * A later style: only what changed is written, and what is gone is unset. Every new value is checked before the first op is
 * written, so a value that throws leaves the batch as it was (D-61 Q5): an unset written first would leave the engine's node
 * without a prop the shadow tree still has.
 */
export function writeStyleChanges(writer: OpWriter, target: Target, style: Written, previous: Written): void {
  const changed: number[] = [];

  for (let at = 0; at < style.length; at += 2) {
    const name = String(style[at]);
    // The keys mostly come in the order of the last style, so the same place is tried first.
    const before = previous[at] === name ? at : indexOfName(previous, name);

    if (before >= 0 && previous[before + 1] === style[at + 1]) continue;
    checkStyleValue(target, name, style[at + 1]);
    changed.push(at);
  }

  for (let at = 0; at < previous.length; at += 2) {
    const name = String(previous[at]);

    if (style[at] !== name && indexOfName(style, name) < 0) writer.unset(target.id, styleInfo(name).id);
  }

  for (const at of changed) writeProp(writer, target.id, styleInfo(String(style[at])), style[at + 1]);
}
