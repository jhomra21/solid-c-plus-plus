import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";
import type { PropInfo } from "../../../schema/generated/schema.ts";

import type { Tables } from "./tables.ts";

/**
 * Values for one prop, valid and invalid, from the prop's row in schema/generated: its kind, its min and max, its enum. The
 * classes are those of the design (plans/tear-adoption-design.md, section 3.1): valid values sit on the bounds, just inside them
 * and between; invalid ones are just outside the bounds, not finite, not representable, the wrong kind or an unknown enum name.
 * A prop a test adds to a copy of the tables gets its generators from its row, with no code here that names it.
 */

/** What a style entry or an element prop can hold, written in a test, including values the types refuse. */
export type Json = number | string | boolean | null | undefined | readonly Json[] | { readonly [field: string]: Json };

/** The engine's range for a prop with no min or no max (kNoLimit in schema.h), and the largest float32. */
export const NO_LIMIT = 1e30;
export const F32_MAX = 3.4028234663852886e38;
const U32_MAX = 4294967295;
const PRACTICAL = 1e6;
const SMALL_STEP = 0.001;

const WRONG_FOR_NUMBER: readonly Json[] = ["12", "", "abc", null, true, false, [], [1], {}, { value: 1 }];
const NOT_FINITE: readonly Json[] = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
const WRONG_KINDS: readonly Json[] = [0, 1.5, Number.NaN, null, true, [], {}];
const TEXT_SAMPLES: readonly string[] = ["", "a", "ab", "é", "日本語", "🙂", "e\u0301", "a b", "  ", "key-1"];
const HEX = "0123456789abcdefABCDEF";

function pick(values: readonly Json[]): Gen<Json> {
  return gen.constantFrom<Json>(...values);
}

function bounds(info: PropInfo): readonly [number, number] {
  if (info.kind === "u32") return [info.min ?? 0, info.max ?? U32_MAX];

  return [info.min ?? -NO_LIMIT, info.max ?? NO_LIMIT];
}

function numberCandidates(info: PropInfo): readonly number[] {
  const [low, high] = bounds(info);
  const step = info.kind === "u32" ? 1 : SMALL_STEP;
  const wanted = [low, high, low + step, high - step, (low + high) / 2, info.defaultValue, 0, 1, 2, 0.5, 100];

  return wanted.filter((value) => value >= low && value <= high && (info.kind !== "u32" || Number.isInteger(value)));
}

function validNumber(info: PropInfo): Gen<Json> {
  const [low, high] = bounds(info);
  const near = pick(numberCandidates(info));
  const lowest = Math.max(low, -PRACTICAL);
  const highest = Math.min(high, PRACTICAL);
  const between = info.kind === "u32" ? gen.int({ min: lowest, max: highest }) : gen.float64({ min: lowest, max: highest });
  const flags = info.kind === "u32" && low <= 0 && high >= 1 ? [true, false] : [];

  return gen.oneOf<Json>([near, between, ...flags.map((flag) => gen.constant<Json>(flag))]);
}

function outside(info: PropInfo): readonly number[] {
  const [low, high] = bounds(info);
  const values: number[] = [];

  if (info.kind === "u32") {
    values.push(low - 1, high + 1, 0.5, 1.5, low + 0.5);
  } else {
    values.push(-F32_MAX * 2, F32_MAX * 2, -NO_LIMIT * 10, NO_LIMIT * 10);

    if (info.min !== null) values.push(info.min - 1, info.min - SMALL_STEP);

    if (info.max !== null) values.push(info.max + 1, info.max + SMALL_STEP);
  }

  return values;
}

function invalidNumber(info: PropInfo): Gen<Json> {
  const wrong = info.kind === "u32" ? WRONG_FOR_NUMBER.filter((value) => value !== true && value !== false) : WRONG_FOR_NUMBER;

  return pick([...NOT_FINITE, ...outside(info), ...wrong]);
}

function enumNames(info: PropInfo, tables: Tables): readonly string[] {
  const names = tables.enums.get(info.enumName ?? "");

  if (names === undefined) throw new Error(`${info.name} names the enum "${info.enumName}", which the tables do not have`);

  return names;
}

function validEnum(info: PropInfo, tables: Tables): Gen<Json> {
  return pick(enumNames(info, tables));
}

function invalidEnum(info: PropInfo, tables: Tables): Gen<Json> {
  const names = enumNames(info, tables);
  const lookalikes = names.flatMap((name) => [name.toUpperCase(), ` ${name}`, `${name} `, `${name}x`, [name], { name }]);
  const unknown = ["", "unknown", "__proto__", "0", ...lookalikes].filter((value) => !names.includes(String(value)) || Object(value) === value);

  return pick([...unknown, 0, 1, -1, ...NOT_FINITE, null, true, [], {}]);
}

function hexDigits(length: number): Gen<string> {
  return gen.stringOf(gen.constantFrom(...HEX), { minLength: length, maxLength: length });
}

function validColor(): Gen<Json> {
  const hex = gen.oneOf(hexDigits(6), hexDigits(8)).map((digits) => `#${digits}`);
  const fixed = pick(["#000000", "#ffffff", "#00000000", "#ffffffff", "#12abEF", "#FF00FF80"]);
  const packed = pick([0, 1, 255, 0xff0000ff, U32_MAX]);

  return gen.oneOf<Json>([hex, fixed, packed, gen.int({ min: 0, max: U32_MAX })]);
}

function invalidColor(): Gen<Json> {
  const badText = ["", "#", "#fff", "#12345", "#1234567", "#123456789", "#gggggg", "red", "rgb(0,0,0)", "ff0000", " #ff0000", "#ff0000 "];

  // An integer outside 0 to 2^32 - 1 is refused, not wrapped (D-61 Q5; found by T1's review of colorBits).
  const outOfRange = [-1, U32_MAX + 1, 2 ** 40, -(2 ** 32), 1e30, -1e30, Number.MAX_SAFE_INTEGER];

  return pick([...badText, ...outOfRange, ["#ff0000"], 1.5, -0.5, ...NOT_FINITE, ...WRONG_KINDS.filter((value) => value !== 0)]);
}

function lengthsOf(info: PropInfo): readonly [number, number] {
  return [info.min ?? 0, info.max ?? 24];
}

function validText(info: PropInfo): Gen<Json> {
  const [min, max] = lengthsOf(info);
  const fits = TEXT_SAMPLES.filter((text) => [...text].length >= min && [...text].length <= max);
  const random = gen.string({ minLength: min, maxLength: max });

  return fits.length === 0 ? random : gen.oneOf<Json>([random, pick(fits)]);
}

function invalidText(info: PropInfo): Gen<Json> {
  const [min, max] = lengthsOf(info);
  const lengths: Json[] = [];

  if (min > 0) lengths.push("x".repeat(min - 1));

  if (info.max !== null) lengths.push("x".repeat(max + 1));

  return pick([...lengths, ...WRONG_KINDS, ["a"], 12]);
}

/** Values the prop accepts. */
export function validFor(info: PropInfo, tables: Tables): Gen<Json> {
  switch (info.kind) {
    case "f32":
    case "u32":
      return validNumber(info);
    case "enum":
      return validEnum(info, tables);
    case "color":
      return validColor();
    case "str":
      return validText(info);
  }
}

/** Values the prop must refuse at the call site. */
export function invalidFor(info: PropInfo, tables: Tables): Gen<Json> {
  switch (info.kind) {
    case "f32":
    case "u32":
      return invalidNumber(info);
    case "enum":
      return invalidEnum(info, tables);
    case "color":
      return invalidColor();
    case "str":
      return invalidText(info);
  }
}
